/**
 * The Monitor alarm Source: what `monitor-cli` prints becomes senderless Triggers, the kind's switches decide which rows its
 * admission table offers, and one polling round remembers each alarm's last status so a recovery or a second firing is seen.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Store } from '../src/app/store.ts'
import type { Trigger } from '../src/core/index.ts'
import type { Commands } from '../src/infra/commands.ts'
import { KV, type Family, type Key } from '../src/kv.ts'
import type { SourceContext } from '../src/sources/host.ts'
import { MonitorConfigSchema, monitorKind, monitorReady } from '../src/sources/platform/monitor/kind.ts'
import { pollMonitor } from '../src/sources/platform/monitor/poll.ts'
import { listAlarms } from '../src/sources/platform/monitor/read.ts'
import { roundError } from '../src/sources/platform/round.ts'
import { alarmTrigger, recoveryTrigger } from '../src/sources/platform/monitor/trigger.ts'
import { testDeployment } from './fixtures/deployment.ts'

const SERVICE = 'bfe-pricing-simulate-svc'

/** One alarm as `monitor-cli alert list_alarms` prints it; its timestamps are epoch milliseconds. */
const alarm = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 50985719, appid: SERVICE, rule_id: '12233', rule_name: '【交易订单】filing 调用 HBase 错误 > 5', rule_type: 'custom',
  severity: 'p1', status: 'active', content: '错误数 6', instance: '10.0.0.1:8080', instance_name: 'filing-1', value: 6,
  team: '交易', path: 'filing/hbase', owner: ['qi428.zhang'], contact_users: null, tags: null, outlier_label: '',
  started_at: 1796576461000, created_at: 1796576461000, updated_at: 1796576522000, ...over,
})

interface Runs { program: string; args: string[] }
/** A `Commands` stand-in: `run` answers from `answer`, and every call is recorded. */
function commandsOf(answer: (args: string[]) => unknown): { commands: Commands; runs: Runs[] } {
  const runs: Runs[] = []
  const commands = {
    run: async (program: string, args: string[]) => {
      runs.push({ program, args })
      const result = answer(args)
      if (result instanceof Error) throw result
      return JSON.stringify(result)
    },
    withSignal: () => commands,
  } as unknown as Commands
  return { commands, runs }
}

/** The alarms of one read, with the total the window holds. */
const page = (list: unknown[], total = list.length) => ({ ret: 0, msg: '', data: { list, total, page: 1, page_size: 50 } })

interface Harness { ctx: SourceContext; received: Trigger[]; labels: Map<string, string> }
/** A SourceContext over the in-memory Store, with the Triggers it received and the Threads it described recorded. */
function contextOf(store: Store, commands: Commands, config: Record<string, unknown> | null, instance = 'monitor'): Harness {
  const received: Trigger[] = []
  const labels = new Map<string, string>()
  const ctx = {
    commands,
    config: <C extends Record<string, unknown>>(id: string) => (id === instance && config ? config as C : undefined),
    state: {
      get: <V>(key: Key<V>) => store.get(key),
      set: <V>(key: Key<V>, value: V | undefined) => { if (value === undefined) store.delete(key); else store.set(key, value) },
      keys: <V>(family: Family<V, never>) => store.keys(family),
    },
    receive: async (trigger: Trigger) => { received.push(trigger); return {} as never },
    threads: { describe: (key: string, description: { label?: string }) => { labels.set(key, description.label ?? '') } },
  } as unknown as SourceContext
  return { ctx, received, labels }
}

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'platform-monitor-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

describe('monitor-cli reads', () => {
  it('asks for the first page of one window, narrowed by service and severity', async () => {
    const { commands, runs } = commandsOf(() => page([alarm()], 3))
    const read = await listAlarms(commands, 'monitor-cli', 'cn-prd', { start: 1, end: 2, pageSize: 50, appid: SERVICE, severity: 'p1' })
    expect(read.alarms.map(item => item.id)).toEqual([50985719])
    expect(read.total).toBe(3)
    expect(runs[0]).toEqual({ program: 'monitor-cli', args: ['--env', 'cn-prd', 'alert', 'list_alarms', '--query.start=1', '--query.end=2',
      '--query.page=1', '--query.page_size=50', `--query.appid=${SERVICE}`, '--query.severity=p1', '--json'] })
  })

  it('leaves out the service and the severity it was not given', async () => {
    const { commands, runs } = commandsOf(() => page([]))
    await listAlarms(commands, 'monitor-cli', 'cn-prd', { start: 1, end: 2, pageSize: 50 })
    expect(runs[0]!.args).not.toContain(`--query.appid=${SERVICE}`)
    expect(runs[0]!.args.some(arg => arg.startsWith('--query.severity'))).toBe(false)
  })

  it('refuses a read the CLI reports as failed, without naming the service it asked for', async () => {
    const { commands } = commandsOf(() => ({ ret: 400, msg: 'page size is too large' }))
    const read = listAlarms(commands, 'monitor-cli', 'cn-prd', { start: 1, end: 2, pageSize: 50, appid: SERVICE })
    await expect(read).rejects.toThrow('monitor-cli reported a failure: page size is too large')
    await read.catch((error: Error) => expect(error.message).not.toContain(SERVICE))
  })

  it('reads a window with no alarm at all, which the CLI answers with a null list', async () => {
    const { commands } = commandsOf(() => ({ ret: 0, msg: '', data: { list: null, total: 0, page: 1, page_size: 50 } }))
    expect(await listAlarms(commands, 'monitor-cli', 'cn-prd', { start: 1, end: 2, pageSize: 50 })).toEqual({ alarms: [], total: 0 })
  })

  it('counts what it could not parse', async () => {
    const { commands } = commandsOf(() => page([alarm(), { rule_name: 'no id' }]))
    const tally = { skipped: 0 }
    const read = await listAlarms(commands, 'monitor-cli', 'cn-prd', { start: 1, end: 2, pageSize: 50 }, tally)
    expect(read.alarms).toHaveLength(1)
    expect(tally.skipped).toBe(1)
  })
})

describe('alarms as Triggers', () => {
  it('writes a firing alarm on its own Thread, with the people it names', () => {
    const trigger = alarmTrigger('monitor', alarm({ owner: ['qi428.zhang', { id: 1 }] }) as never, '2026-12-04T10:02:02.000Z')
    expect(trigger.text).toContain('Monitor 告警触发：【交易订单】filing 调用 HBase 错误 > 5（P1）')
    expect(trigger.text).toContain('当前值：6')
    expect(trigger.text).toContain('负责人：qi428.zhang')
    expect(trigger.text).toContain('开始时间：2026-12-06T17:01:01.000Z')
    expect(trigger.threads).toEqual([{ source: 'monitor', id: 'alarm:50985719' }])
    expect(trigger.actor).toEqual({ source: 'monitor', id: '' })
    expect(trigger.human).toBe(false)
    expect(trigger.meta).toMatchObject({ row: 'alarm', alarmId: 50985719, appid: SERVICE, severity: 'p1', status: 'active' })
  })

  it('gives a recovery its own ID, and each state of one alarm a distinct one', () => {
    const firing = alarmTrigger('monitor', alarm() as never)
    const recovered = recoveryTrigger('monitor', alarm({ status: 'recovered', updated_at: 1796576600000 }) as never)
    expect(recovered.text).toContain('Monitor 告警恢复')
    expect(recovered.text).not.toContain('当前值')
    expect(recovered.id).not.toBe(firing.id)
    expect(recoveryTrigger('monitor', alarm({ status: 'recovered', updated_at: 1796576600000 }) as never).id).toBe(recovered.id)
  })
})

describe('the monitor kind', () => {
  it('defaults every switch off, and refuses a service listed twice', () => {
    expect(MonitorConfigSchema.parse({})).toMatchObject({ cli: 'monitor-cli', env: 'cn-prd', severity: '', watchAlarms: false,
      watchRecoveries: false, pollSeconds: 120, failuresBeforeError: 3 })
    expect(MonitorConfigSchema.safeParse({ appids: [{ appid: 'a' }, { appid: 'a' }] }).success).toBe(false)
    expect(MonitorConfigSchema.safeParse({ severity: 'p3' }).success).toBe(false)
  })

  it('has something to read while either switch is on', () => {
    expect(monitorReady(MonitorConfigSchema.parse({}))).toBe(false)
    expect(monitorReady(MonitorConfigSchema.parse({ watchAlarms: true }))).toBe(true)
    expect(monitorReady(MonitorConfigSchema.parse({ watchRecoveries: true }))).toBe(true)
  })

  it('observes an event only while its own switch is on, on the row that switch names', () => {
    const config = MonitorConfigSchema.parse({ watchAlarms: true })
    expect(monitorKind.scope!({ meta: { row: 'alarm' } }, config)).toEqual({ listened: true, observed: true, row: 'alarm' })
    expect(monitorKind.scope!({ meta: { row: 'recovery' } }, config)).toEqual({ listened: true, observed: false, row: 'recovery' })
    expect(monitorKind.scope!({ meta: {} }, config)).toEqual({ listened: true, observed: false })
  })

  it('offers one admission row per kind of event, and only the cell a senderless event can use', () => {
    const rows = monitorKind.policy!.rows!({ watchAlarms: true })
    expect(rows.map(row => row.id)).toEqual(['alarm', 'recovery'])
    expect(rows[0]).toMatchObject({ note: { zh: '接收', en: 'Received' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true } })
    expect(rows[1]).toMatchObject({ note: { zh: '不接收', en: 'Not received' }, cells: { unlistedUnaddressed: false } })
  })

  it('warns while a switched-on row is still ignored by the admission table', () => {
    const warnings = monitorKind.policy!.warnings!
    expect(warnings({ watchAlarms: true }, { allowed: [] })).toHaveLength(1)
    expect(warnings({ watchAlarms: true }, { allowed: [], admission: { alarm: { unlistedUnaddressed: 'inferred' } } })).toHaveLength(0)
    expect(warnings({}, { allowed: [] })).toHaveLength(0)
  })

  it('names the CLI, the environment and the services it watches for the Executor', () => {
    const config = MonitorConfigSchema.parse({ env: 'sg-prd', appids: [{ appid: 'a' }, { appid: 'b' }] })
    expect(monitorKind.environment!.values({ deployment: testDeployment(), config })).toEqual({
      DSH_HLL_SUPERAGENT_MONITOR_CLI: 'monitor-cli', DSH_HLL_SUPERAGENT_MONITOR_ENV: 'sg-prd', DSH_HLL_SUPERAGENT_MONITOR_APPIDS: 'a,b' })
    expect(monitorKind.environment!.values({ deployment: testDeployment(), config: MonitorConfigSchema.parse({}) })
      .DSH_HLL_SUPERAGENT_MONITOR_APPIDS).toBe('')
  })
})

describe('the polling round', () => {
  const config = (over: Record<string, unknown> = {}) => MonitorConfigSchema.parse({ watchAlarms: true, watchRecoveries: true,
    appids: [{ appid: SERVICE }], ...over })

  it('writes a baseline on the first round and receives nothing', async () => {
    const { commands, runs } = commandsOf(() => page([alarm()]))
    const harness = contextOf(store, commands, config())
    const round = await pollMonitor(harness.ctx, 'monitor', config())
    expect(round).toEqual({ received: 0, failures: [], tally: { skipped: 0 } })
    expect(harness.received).toEqual([])
    expect(runs).toHaveLength(1)
    expect(store.get(KV.monitor.alarms('monitor', SERVICE))).toEqual({ statuses: { '50985719': 'active' } })
  })

  it('receives an alarm that started firing, oldest first, and not one that is already over', async () => {
    const state: { list: unknown[] } = { list: [alarm({ id: 1, status: 'active' })] }
    const { commands } = commandsOf(() => page(state.list))
    const harness = contextOf(store, commands, config())
    await pollMonitor(harness.ctx, 'monitor', config())
    state.list = [alarm({ id: 2, status: 'active', started_at: 1796576500000 }), alarm({ id: 1, status: 'active' }),
      alarm({ id: 3, status: 'recovered', started_at: 1796576400000 })]
    const round = await pollMonitor(harness.ctx, 'monitor', config())
    expect(round.received).toBe(1)
    expect(harness.received.map(trigger => trigger.meta.alarmId)).toEqual([2])
    expect(harness.labels.get('monitor:alarm:2')).toContain(SERVICE)
  })

  it('receives the recovery of an alarm it saw firing, and a firing again after that', async () => {
    const state: { list: unknown[] } = { list: [alarm({ status: 'active' })] }
    const { commands } = commandsOf(() => page(state.list))
    const harness = contextOf(store, commands, config())
    await pollMonitor(harness.ctx, 'monitor', config())
    state.list = [alarm({ status: 'recovered', updated_at: 1796576600000 })]
    expect((await pollMonitor(harness.ctx, 'monitor', config())).received).toBe(1)
    expect(harness.received[0]!.meta.row).toBe('recovery')
    state.list = [alarm({ status: 'active', updated_at: 1796576700000 })]
    expect((await pollMonitor(harness.ctx, 'monitor', config())).received).toBe(1)
    expect(harness.received[1]!.meta.row).toBe('alarm')
  })

  it('receives nothing for a kind of event whose switch is off', async () => {
    const state: { list: unknown[] } = { list: [alarm({ status: 'active' })] }
    const { commands } = commandsOf(() => page(state.list))
    const off = config({ watchRecoveries: false })
    const harness = contextOf(store, commands, off)
    await pollMonitor(harness.ctx, 'monitor', off)
    state.list = [alarm({ id: 2, status: 'active' }), alarm({ status: 'recovered', updated_at: 1796576600000 })]
    const round = await pollMonitor(harness.ctx, 'monitor', off)
    expect(round.received).toBe(1)
    expect(harness.received.map(trigger => trigger.meta.row)).toEqual(['alarm'])
  })

  it('remembers an alarm that left the window, so it is neither new when it returns nor lost when it recovers', async () => {
    const state: { list: unknown[] } = { list: [alarm({ status: 'active' })] }
    const { commands } = commandsOf(() => page(state.list))
    const harness = contextOf(store, commands, config())
    await pollMonitor(harness.ctx, 'monitor', config())
    state.list = []
    expect((await pollMonitor(harness.ctx, 'monitor', config())).received).toBe(0)
    state.list = [alarm({ status: 'active', updated_at: 1796576800000 })]
    expect((await pollMonitor(harness.ctx, 'monitor', config())).received).toBe(0)
    state.list = [alarm({ status: 'recovered', updated_at: 1796576900000 })]
    expect((await pollMonitor(harness.ctx, 'monitor', config())).received).toBe(1)
    expect(harness.received[0]!.meta.row).toBe('recovery')
  })

  it('says so when the window holds more alarms than one page can carry', async () => {
    const { commands } = commandsOf(() => page([alarm()], 120))
    const harness = contextOf(store, commands, config())
    const round = await pollMonitor(harness.ctx, 'monitor', config())
    expect(round.failures).toEqual([`alarms ${SERVICE}: read 1 of 120 in the window; narrow the services or the severity`])
    expect(roundError(round)?.message).toContain('1 reads failed')
  })

  it('reads every alarm the account can see while no service is named, and keeps a failing scope from stopping the others', async () => {
    const { commands, runs } = commandsOf(args => args.some(arg => arg === `--query.appid=${SERVICE}`)
      ? new Error('monitor-cli exited with 1') : page([alarm()]))
    const two = MonitorConfigSchema.parse({ watchAlarms: true, appids: [{ appid: SERVICE }, { appid: 'other-svc' }] })
    const harness = contextOf(store, commands, two)
    const round = await pollMonitor(harness.ctx, 'monitor', two)
    expect(round.failures).toEqual([`alarms ${SERVICE}: Error: monitor-cli exited with 1`])
    expect(round.received).toBe(0)
    expect(store.get(KV.monitor.alarms('monitor', 'other-svc'))).toEqual({ statuses: { '50985719': 'active' } })
    const all = MonitorConfigSchema.parse({ watchAlarms: true })
    await pollMonitor(contextOf(store, commands, all).ctx, 'monitor', all)
    expect(runs.at(-1)!.args.some(arg => arg.startsWith('--query.appid'))).toBe(false)
  })
})
