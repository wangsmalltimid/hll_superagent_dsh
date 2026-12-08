/**
 * The Lone platform Source: what `lone-cli` prints becomes senderless Triggers, the kind's switches decide which rows its
 * admission table offers, and one polling round reads every target against its own baseline.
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
import { LoneConfigSchema, loneKind, loneReady } from '../src/sources/platform/lone/kind.ts'
import { pollLone } from '../src/sources/platform/lone/poll.ts'
import { listArtifacts, listReleases, readNamespace } from '../src/sources/platform/lone/read.ts'
import { roundError } from '../src/sources/platform/round.ts'
import { apolloChanges, apolloTrigger, buildTrigger, releaseTrigger } from '../src/sources/platform/lone/trigger.ts'
import { testDeployment } from './fixtures/deployment.ts'

const SERVICE = 'bfe-pricing-simulate-svc'
const TARGET = { appid: SERVICE, relType: '2' }
const NAMESPACE = { appid: SERVICE, namespace: 'application', cluster: 'default' }

/** One release record as `lone-cli release list` prints it, newest first. */
const release = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: '1312490', status: '1', service: SERVICE, rel_type: 2, hll_group: '', hll_zone: '', build_branch: 'release/simulate/v4',
  build_id: '4330495', build_version: '17c4fbc4 - log default', release_version: 'v61890', task_name: '【测算】大小车分车型价格倒挂冒泡',
  user_name: 'qi428.zhang', created_at: '2026-12-04 17:59:01', updated_at: '2026-12-04 18:01:24', extra: '发布成功,请关注服务是否正常', ...over,
})
/** One build artifact as `lone-cli ci artifacts` prints it. */
const artifact = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  artifact_id: 6098247, artifact_created_at: '2026-12-04 18:31:01', build_branch: 'release/simulate/v4', build_created_by: 'qi428.zhang',
  build_version: '377b3c9e - [odCover]', image_repo: 'acr', name: 'myhll_k8s/cli_prd_svc:261204182950', pipeline_name: 'default',
  pipeline_run_id: 4331180, short_name: '261204182950_377b3c9e', size: '729M', ...over,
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

/** What one round reads; the test changes it between rounds. */
interface Reads { releases?: unknown[]; artifacts?: unknown[]; apollo?: unknown[] }
/** The three reads of a round, answered from what the test holds. */
const answers = (state: { releases?: unknown[]; artifacts?: unknown[]; apollo?: unknown[] }) => (args: string[]): unknown =>
  args[2] === 'release' ? { ok: true, data: state.releases ?? [] }
    : args[2] === 'ci' ? { ok: true, data: { list: state.artifacts ?? [] } } : { ok: true, data: state.apollo ?? [] }

interface Harness { ctx: SourceContext; received: Trigger[]; labels: Map<string, string> }
/** A SourceContext over the in-memory Store, with the Triggers it received and the Threads it described recorded. */
function contextOf(store: Store, commands: Commands, config: Record<string, unknown> | null, instance = 'lone'): Harness {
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
  directory = mkdtempSync(join(tmpdir(), 'platform-lone-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

describe('lone-cli reads', () => {
  it('reads the newest release records of one service, and counts what it could not parse', async () => {
    const { commands, runs } = commandsOf(() => ({ ok: true, data: [release(), { id: 5 }, release({ id: '1312491' })] }))
    const tally = { skipped: 0 }
    const releases = await listReleases(commands, 'lone-cli', 'cn-prd', TARGET, 20, tally)
    expect(releases.map(item => item.id)).toEqual(['1312490', '1312491'])
    expect(tally.skipped).toBe(1)
    expect(runs[0]).toEqual({ program: 'lone-cli', args: ['-e', 'cn-prd', 'release', 'list', '--appid', SERVICE, '--rel-type', '2', '--limit', '20'] })
  })

  it('refuses a read the CLI reports as failed, without naming the service', async () => {
    const { commands } = commandsOf(() => ({ ok: false, data: [] }))
    await expect(listReleases(commands, 'lone-cli', 'cn-prd', TARGET, 20)).rejects.toThrow('lone-cli reported a failure')
  })

  it('reads a service with no record at all, which the CLI answers with null data', async () => {
    const { commands } = commandsOf(() => ({ ok: true, data: null }))
    expect(await listReleases(commands, 'lone-cli', 'cn-prd', TARGET, 20)).toEqual([])
    expect(await readNamespace(commands, 'lone-cli', 'cn-prd', NAMESPACE)).toEqual({})
  })

  it('reads an artifact list the CLI answers with a null list', async () => {
    const { commands } = commandsOf(() => ({ ok: true, data: { list: null } }))
    expect(await listArtifacts(commands, 'lone-cli', 'cn-prd', SERVICE, 2)).toEqual([])
  })

  it('leaves out the items a namespace marks deleted, and reads a missing value as empty', async () => {
    const { commands, runs } = commandsOf(() => ({ ok: true, data: [
      { key: 'a', value: '1' }, { key: 'b', value: null }, { key: 'c', value: 'x', isDeleted: true }] }))
    expect(await readNamespace(commands, 'lone-cli', 'cn-prd', NAMESPACE)).toEqual({ a: '1', b: '' })
    expect(runs[0]!.args).toEqual(['-e', 'cn-prd', 'apollo', 'namespace', '--appid', SERVICE, '--namespaceName', 'application', '--cluster-name', 'default'])
  })

  it('cuts the artifact list to the limit, as the CLI ignores the page size it is given', async () => {
    const { commands, runs } = commandsOf(() => ({ ok: true, data: { list: [1, 2, 3].map(id => artifact({ artifact_id: id })) } }))
    const artifacts = await listArtifacts(commands, 'lone-cli', 'cn-prd', SERVICE, 2)
    expect(artifacts.map(item => item.artifact_id)).toEqual([1, 2])
    expect(runs[0]!.args).toEqual(['-e', 'cn-prd', 'ci', 'artifacts', '--appid', SERVICE, '--num-per-page', '2'])
  })
})

describe('Lone events as Triggers', () => {
  it('writes a release on its own Thread, naming the swim lane when it has one', () => {
    const trigger = releaseTrigger('lone', release({ hll_zone: 'zone-1', hll_group: 'g1' }) as never, '2')
    expect(trigger.at).toBe('2026-12-04T10:01:24.000Z')
    expect(trigger.text).toContain('Lone 发布成功')
    expect(trigger.text).toContain('泳道：zone-1（多泳道发布）')
    expect(trigger.text).toContain('操作人：qi428.zhang')
    expect(trigger.threads).toEqual([{ source: 'lone', id: 'release:1312490' }])
    expect(trigger.actor).toEqual({ source: 'lone', id: '' })
    expect(trigger.human).toBe(false)
    expect(trigger.meta).toMatchObject({ row: 'release', releaseId: '1312490', appid: SERVICE, relType: '2', status: '1', zone: 'zone-1' })
  })

  it('says a release without a lane is a normal one, and gives each status its own ID', () => {
    expect(releaseTrigger('lone', release() as never, '2').text).toContain('泳道：无（常规发布）')
    expect(releaseTrigger('lone', release({ status: '2' }) as never, '2').text).toContain('Lone 发布失败')
    expect(releaseTrigger('lone', release() as never, '2').id).toBe(releaseTrigger('lone', release() as never, '2').id)
    expect(releaseTrigger('lone', release() as never, '2').id).not.toBe(releaseTrigger('lone', release({ status: '2' }) as never, '2').id)
  })

  it('names the keys of a namespace that were added, removed or given another value', () => {
    expect(apolloChanges({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' })).toEqual([{ key: 'b', before: '2', after: '3' }, { key: 'c', after: '4' }])
    expect(apolloChanges({ a: '1' }, {})).toEqual([{ key: 'a', before: '1' }])
    const trigger = apolloTrigger('lone', NAMESPACE, [{ key: 'b', before: '2', after: '3' }, { key: 'c', after: '4' }, { key: 'd', before: '9' }])
    expect(trigger.text).toContain('修改 b：2 → 3')
    expect(trigger.text).toContain('新增 c = 4')
    expect(trigger.text).toContain('删除 d（原值 9）')
    expect(trigger.threads).toEqual([{ source: 'lone', id: `apollo:${SERVICE}:application:default` }])
    expect(trigger.meta).toMatchObject({ row: 'apollo', keys: ['b', 'c', 'd'] })
  })

  it('writes a build artifact on its own Thread, with the time the platform printed', () => {
    const trigger = buildTrigger('lone', SERVICE, artifact() as never)
    expect(trigger.at).toBe('2026-12-04T10:31:01.000Z')
    expect(trigger.text).toContain(`Lone 构建成功：${SERVICE}`)
    expect(trigger.text).toContain('流水线：default #4331180')
    expect(trigger.threads).toEqual([{ source: 'lone', id: 'build:6098247' }])
    expect(trigger.meta).toMatchObject({ row: 'build', artifactId: 6098247, appid: SERVICE, pipeline: 'default' })
  })
})

describe('the lone kind', () => {
  it('defaults every switch off, and refuses a service or namespace listed twice', () => {
    expect(LoneConfigSchema.parse({})).toMatchObject({ cli: 'lone-cli', env: 'cn-prd', watchRelease: false, watchApollo: false,
      watchBuild: false, pollSeconds: 120, failuresBeforeError: 3 })
    expect(LoneConfigSchema.safeParse({ services: [{ appid: 'a' }, { appid: 'a' }] }).success).toBe(false)
    expect(LoneConfigSchema.safeParse({ services: [{ appid: 'a', relType: '1' }, { appid: 'a', relType: '2' }] }).success).toBe(true)
    expect(LoneConfigSchema.safeParse({ apollo: [{ appid: 'a' }, { appid: 'a' }] }).success).toBe(false)
    expect(LoneConfigSchema.safeParse({ env: 'nowhere' }).success).toBe(false)
  })

  it('has something to read only while a switch is on and names a target', () => {
    expect(loneReady(LoneConfigSchema.parse({}))).toBe(false)
    expect(loneReady(LoneConfigSchema.parse({ watchRelease: true }))).toBe(false)
    expect(loneReady(LoneConfigSchema.parse({ watchRelease: true, services: [TARGET] }))).toBe(true)
    expect(loneReady(LoneConfigSchema.parse({ watchBuild: true, services: [TARGET] }))).toBe(true)
    expect(loneReady(LoneConfigSchema.parse({ watchApollo: true, apollo: [NAMESPACE] }))).toBe(true)
  })

  it('observes an event only while its own switch is on, on the row that switch names', () => {
    const config = LoneConfigSchema.parse({ watchRelease: true })
    expect(loneKind.scope!({ meta: { row: 'release' } }, config)).toEqual({ listened: true, observed: true, row: 'release' })
    expect(loneKind.scope!({ meta: { row: 'build' } }, config)).toEqual({ listened: true, observed: false, row: 'build' })
    expect(loneKind.scope!({ meta: {} }, config)).toEqual({ listened: true, observed: false })
  })

  it('offers one admission row per kind of event, and only the cell a senderless event can use', () => {
    const rows = loneKind.policy!.rows!({ watchRelease: true, watchBuild: true })
    expect(rows.map(row => row.id)).toEqual(['release', 'apollo', 'build'])
    expect(rows[0]).toMatchObject({ note: { zh: '接收', en: 'Received' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true } })
    expect(rows[2]!.cells.unlistedUnaddressed).toBe(true)
    expect(rows[1]).toMatchObject({ note: { zh: '不接收', en: 'Not received' }, cells: { unlistedUnaddressed: false } })
  })

  it('warns while a switched-on row is still ignored by the admission table, or has nothing to read', () => {
    const warnings = loneKind.policy!.warnings!
    expect(warnings({ watchRelease: true, services: [TARGET] }, { allowed: [] })).toHaveLength(1)
    expect(warnings({ watchRelease: true, services: [TARGET] },
      { allowed: [], admission: { release: { unlistedUnaddressed: 'inferred' } } })).toHaveLength(0)
    // On with nothing configured to read is its own mistake, and both are reported.
    expect(warnings({ watchRelease: true }, { allowed: [] })).toHaveLength(2)
    expect(warnings({}, { allowed: [] })).toHaveLength(0)
  })

  it('names the CLI, the environment and the services it watches for the Executor', () => {
    const config = LoneConfigSchema.parse({ env: 'sg-prd', services: [{ appid: 'a' }, { appid: 'b', relType: '1' }], apollo: [{ appid: 'a' }] })
    expect(loneKind.environment!.values({ deployment: testDeployment(), config })).toEqual({
      DSH_HLL_SUPERAGENT_LONE_CLI: 'lone-cli', DSH_HLL_SUPERAGENT_LONE_ENV: 'sg-prd', DSH_HLL_SUPERAGENT_LONE_APPIDS: 'a,b' })
  })
})

describe('the polling round', () => {
  it('writes a baseline on the first round and receives nothing', async () => {
    const state: Reads = { releases: [release({ status: '3' })] }
    const { commands, runs } = commandsOf(answers(state))
    const config = LoneConfigSchema.parse({ watchRelease: true, services: [TARGET] })
    const harness = contextOf(store, commands, config)
    const round = await pollLone(harness.ctx, 'lone', config)
    expect(round).toEqual({ received: 0, failures: [], tally: { skipped: 0 } })
    expect(harness.received).toEqual([])
    expect(runs).toHaveLength(1)
    expect(store.get(KV.lone.release('lone', `${SERVICE}/2`))).toEqual({ statuses: { '1312490': '3' } })
  })

  it('receives a release that reached success or failure, oldest first, and not one still running', async () => {
    const state: Reads = { releases: [release({ id: '2', status: '1' }), release({ id: '1', status: '3' }), release({ id: '0', status: '3' })] }
    const { commands } = commandsOf(answers(state))
    const config = LoneConfigSchema.parse({ watchRelease: true, services: [TARGET] })
    const harness = contextOf(store, commands, config)
    await pollLone(harness.ctx, 'lone', config)
    state.releases = [release({ id: '2', status: '1' }), release({ id: '1', status: '2' }), release({ id: '0', status: '3' })]
    const round = await pollLone(harness.ctx, 'lone', config)
    expect(round.received).toBe(1)
    expect(harness.received.map(trigger => trigger.meta.releaseId)).toEqual(['1'])
    expect(harness.received[0]!.text).toContain('Lone 发布失败')
    expect(harness.labels.get('lone:release:1')).toBe(`${SERVICE} 发布 1`)
    // The settled release it already knew is not received again.
    expect((await pollLone(harness.ctx, 'lone', config)).received).toBe(0)
  })

  it('receives a build artifact it had not seen, and remembers the ones it has', async () => {
    const state: Reads = { artifacts: [artifact({ artifact_id: 2 }), artifact({ artifact_id: 1 })] }
    const { commands } = commandsOf(answers(state))
    const config = LoneConfigSchema.parse({ watchBuild: true, services: [TARGET] })
    const harness = contextOf(store, commands, config)
    expect((await pollLone(harness.ctx, 'lone', config)).received).toBe(0)
    state.artifacts = [artifact({ artifact_id: 3 }), artifact({ artifact_id: 2 }), artifact({ artifact_id: 1 })]
    const round = await pollLone(harness.ctx, 'lone', config)
    expect(round.received).toBe(1)
    expect(harness.received[0]!.meta.artifactId).toBe(3)
    expect(store.get(KV.lone.build('lone', SERVICE))).toEqual({ ids: ['3', '2', '1'] })
  })

  it('receives one event for the keys of a namespace that changed, and none for the keys that did not', async () => {
    const state: Reads = { apollo: [{ key: 'a', value: '1' }, { key: 'b', value: '2' }] }
    const { commands } = commandsOf(answers(state))
    const config = LoneConfigSchema.parse({ watchApollo: true, apollo: [NAMESPACE] })
    const harness = contextOf(store, commands, config)
    expect((await pollLone(harness.ctx, 'lone', config)).received).toBe(0)
    state.apollo = [{ key: 'a', value: '1' }, { key: 'b', value: '3' }, { key: 'c', value: '4', isDeleted: true }]
    const round = await pollLone(harness.ctx, 'lone', config)
    expect(round.received).toBe(1)
    expect(harness.received[0]!.text).toContain('修改 b：2 → 3')
    expect(harness.received[0]!.meta.keys).toEqual(['b'])
    expect(store.get(KV.lone.apollo('lone', `${SERVICE}/application/default`))).toEqual({ values: { a: '1', b: '3' } })
  })

  it('keeps reading the other targets when one read fails, and says which one did', async () => {
    const { commands } = commandsOf(args => args[2] === 'release' ? new Error('lone-cli exited with 1') : { ok: true, data: { list: [] } })
    const config = LoneConfigSchema.parse({ watchRelease: true, watchBuild: true, services: [TARGET] })
    const harness = contextOf(store, commands, config)
    const round = await pollLone(harness.ctx, 'lone', config)
    expect(round.failures).toEqual([`release ${SERVICE}: Error: lone-cli exited with 1`])
    expect(roundError(round)?.message).toContain('1 reads failed')
    expect(store.get(KV.lone.build('lone', SERVICE))).toEqual({ ids: [] })
  })

  it('reads nothing once the Source is switched off or the round is aborted', async () => {
    const { commands, runs } = commandsOf(answers({ releases: [release()] }))
    const config = LoneConfigSchema.parse({ watchRelease: true, services: [TARGET] })
    await pollLone(contextOf(store, commands, null).ctx, 'lone', config)
    await pollLone(contextOf(store, commands, config).ctx, 'lone', config, AbortSignal.abort())
    expect(runs).toEqual([])
  })
})
