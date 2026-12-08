/**
 * The PMIS platform Source: what `pmis-cli` prints becomes senderless Triggers, the kind's switches decide which rows its
 * admission table offers, and one polling round reads every watched story against its own baseline.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../src/app/store.ts'
import type { Trigger } from '../src/core/index.ts'
import type { Commands } from '../src/infra/commands.ts'
import { KV, type Family, type Key } from '../src/kv.ts'
import type { SourceContext } from '../src/sources/host.ts'
import { PmisConfigSchema, pmisKind, pmisReady, pmisStories, pmisWatchers, storyIdOf } from '../src/sources/platform/pmis/kind.ts'
import { partnerFilter, PmisMcp } from '../src/sources/platform/pmis/mcp.ts'
import { pmisMcpAuth, machinePmisMcp } from '../src/sources/platform/pmis/credentials.ts'
import { pollPmis } from '../src/sources/platform/pmis/poll.ts'
import { readStory } from '../src/sources/platform/pmis/read.ts'
import { roundError } from '../src/sources/platform/round.ts'

const STORY = '145186'
/** One story as `selectStoryDetail` answers it. */
const story = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 145186, projectId: 298, projectName: '小B货运计价', storyTypeName: '技术需求', storyName: '等候费 std 改造',
  relationSystemName: 'bfe-pricing2-svc', status: 11, statusName: '开发中',
  devOwner: { userId: 1, userName: '冉凡', englishName: 'o.ranfan' },
  qaOwner: { userId: 2, userName: '王五', englishName: 'q.wang' },
  assignedPm: { userId: 3, userName: '李四', englishName: 'p.li' },
  planReleaseScheduleDate: '2026-12-20', actualReleaseTime: null, devFinishDate: '2026-12-15', debugFinishDate: '2026-12-18',
  ...over,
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

interface Harness { ctx: SourceContext; received: Trigger[]; labels: Map<string, string> }
/** A SourceContext over the in-memory Store, with the Triggers it received and the Threads it described recorded. */
function contextOf(store: Store, commands: Commands, config: Record<string, unknown> | null, instance = 'pmis'): Harness {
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

const config = (over: Record<string, unknown> = {}) =>
  PmisConfigSchema.parse({ stories: [{ story: STORY }], watchStatus: true, ...over })

let directory: string
let store: Store
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'platform-pmis-'))
  store = new Store(join(directory, 'db.sqlite'))
})
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }) })

describe('story rows', () => {
  it('reads the story id out of an id or a detail URL, and refuses anything else', () => {
    expect(storyIdOf('145186')).toBe('145186')
    expect(storyIdOf('  145186 ')).toBe('145186')
    expect(storyIdOf('https://pmis.huolala.cn/project/detail/story/story-detail?projectId=298&storyId=145186')).toBe('145186')
    expect(storyIdOf('https://pmis.huolala.cn/project/detail/story/story-detail?storyId=145186&projectId=298')).toBe('145186')
    expect(storyIdOf('abc')).toBeUndefined()
    expect(storyIdOf('')).toBeUndefined()
    expect(storyIdOf(undefined)).toBeUndefined()
  })

  it('refuses the same story listed twice, in either form', () => {
    const parsed = PmisConfigSchema.safeParse({ stories: [{ story: '145186' },
      { story: 'https://pmis.huolala.cn/x?storyId=145186' }] })
    expect(parsed.success).toBe(false)
  })

  it('reads one story once even when its row is written twice in different forms, and is ready only with a story and a switch', () => {
    expect(pmisStories(config({ stories: [{ story: '145186' }, { story: 'nonsense' }] }))).toEqual(['145186'])
    expect(pmisReady(config())).toBe(true)
    expect(pmisReady(config({ stories: [] }))).toBe(false)
    expect(pmisReady(config({ watchStatus: false }))).toBe(false)
  })
})

describe('pmis-cli reads', () => {
  it('reads one story through the gateway detail endpoint', async () => {
    const { commands, runs } = commandsOf(() => ({ ok: true, data: story() }))
    const read = await readStory(commands, 'pmis-cli', 'cn-prd', STORY)
    expect(String(read.id)).toBe(STORY)
    expect(read.statusName).toBe('开发中')
    expect(read.devOwner?.userName).toBe('冉凡')
    expect(runs[0]).toEqual({ program: 'pmis-cli', args: ['--env', 'cn-prd', 'api', 'GET',
      '/polaris-gateway/api/story/selectStoryDetail', '--query', `id=${STORY}`] })
  })

  it('refuses a read the CLI reports as failed, and one that answers with no story', async () => {
    await expect(readStory(commandsOf(() => ({ ok: false, error: { code: 1 } })).commands, 'pmis-cli', 'cn-prd', STORY))
      .rejects.toThrow('pmis-cli reported a failure')
    await expect(readStory(commandsOf(() => ({ ok: true, data: null })).commands, 'pmis-cli', 'cn-prd', STORY))
      .rejects.toThrow('pmis-cli returned no story')
  })
})

describe('one polling round', () => {
  it('writes the baseline on its first read and receives nothing', async () => {
    const { commands } = commandsOf(() => ({ ok: true, data: story() }))
    const { ctx, received } = contextOf(store, commands, config())
    const round = await pollPmis(ctx, 'pmis', config(), new AbortController().signal)
    expect(round.received).toBe(0)
    expect(roundError(round)).toBeUndefined()
    expect(received).toEqual([])
    expect(store.get(KV.pmis.status('pmis', STORY))).toEqual({ status: '11', statusName: '开发中' })
  })

  it('receives one Trigger when the story moved, and nothing when it did not', async () => {
    let current = story()
    const { commands } = commandsOf(() => ({ ok: true, data: current }))
    const { ctx, received, labels } = contextOf(store, commands, config())
    await pollPmis(ctx, 'pmis', config(), new AbortController().signal)
    current = story({ status: 13, statusName: '待联调' })
    const round = await pollPmis(ctx, 'pmis', config(), new AbortController().signal)
    expect(round.received).toBe(1)
    expect(received[0]!.text).toContain('状态：开发中 → 待联调')
    expect(received[0]!.text).toContain('《等候费 std 改造》')
    expect(received[0]!.text).toContain('涉及系统：bfe-pricing2-svc')
    expect(received[0]!.text).toContain('预计发布：2026-12-20')
    expect(received[0]!.meta).toMatchObject({ row: 'status', storyId: STORY, status: '13', fromStatus: '11' })
    expect(received[0]!.human).toBe(false)
    expect(received[0]!.actor).toEqual({ source: 'pmis', id: '' })
    expect(labels.get(`pmis:story:${STORY}`)).toBe('PMIS 等候费 std 改造')
    // The second read of the same status says nothing more.
    expect((await pollPmis(ctx, 'pmis', config(), new AbortController().signal)).received).toBe(0)
    expect(received).toHaveLength(1)
  })

  it('keeps one failing story from stopping the others, and reports the round', async () => {
    const { commands } = commandsOf(args => args.includes(`id=2`) ? { ok: false } : { ok: true, data: story() })
    const { ctx } = contextOf(store, commands, config({ stories: [{ story: '2' }, { story: STORY }] }))
    const round = await pollPmis(ctx, 'pmis', config({ stories: [{ story: '2' }, { story: STORY }] }), new AbortController().signal)
    expect(round.received).toBe(0)
    expect(round.failures).toHaveLength(1)
    expect(roundError(round)?.message).toContain('1 reads failed')
    expect(store.get(KV.pmis.status('pmis', STORY))).toEqual({ status: '11', statusName: '开发中' })
  })

  it('reads nothing while the source is switched off', async () => {
    const { commands, runs } = commandsOf(() => ({ ok: true, data: story() }))
    const { ctx, received } = contextOf(store, commands, config({ watchStatus: false }))
    expect((await pollPmis(ctx, 'pmis', config({ watchStatus: false }), new AbortController().signal)).received).toBe(0)
    expect(runs).toEqual([])
    expect(received).toEqual([])
  })
})

describe('the automatic watch over MCP', () => {
  const overMcp = (over: Record<string, unknown> = {}) =>
    config({ stories: [], watchMine: true, mcpUrl: 'https://pmis-agent/sse', mcpToken: 'token', ...over })
  /** A transport the round reads instead of opening a session, counting the rounds it served. */
  const transportOf = (answer: () => unknown[]) => {
    const calls = { count: 0 }
    return { calls, transport: { query: async () => { calls.count += 1; return answer() as never } } }
  }

  it('watches the account itself, the people listed, or both, in one filter', () => {
    expect(pmisWatchers(config({ watchMine: false }))).toEqual([])
    expect(pmisWatchers(config({ watchMine: true }))).toEqual(['__ME__'])
    expect(pmisWatchers(config({ watchMine: false, people: [{ person: 'o.ranfan' }, { person: ' o.lisi ' }] })))
      .toEqual(['o.ranfan', 'o.lisi'])
    const watchers = pmisWatchers(config({ watchMine: true, people: [{ person: 'o.ranfan' }] }))
    expect(watchers).toEqual(['__ME__', 'o.ranfan'])
    expect(partnerFilter(watchers)).toContain('"viewCondition":"user=__ME__,o.ranfan"')
    // A person listed without the account's own switch is enough to have something to read.
    expect(pmisReady(config({ stories: [], people: [{ person: 'o.ranfan' }], mcpUrl: 'https://pmis-agent/sse', mcpToken: 'token' })))
      .toBe(true)
  })

  it('is ready with the switch and something to watch, whatever the MCP settings say', () => {
    expect(pmisReady(overMcp())).toBe(true)
    // The address and token may stay empty: the round reads the machine's own pmis-mcp instead.
    expect(pmisReady(overMcp({ mcpUrl: '', mcpToken: '' }))).toBe(true)
    expect(pmisReady(overMcp({ watchMine: false }))).toBe(false)
    const stored = PmisConfigSchema.parse({ watchStatus: true, stories: [], watchMine: true }) as unknown as Record<string, unknown>
    expect(pmisKind.policy!.warnings!(stored,
      { allowed: [], admission: { status: { unlistedUnaddressed: 'inferred' } } }).map(warning => warning.zh).join(' '))
      .not.toContain('MCP')
  })

  it('records the stories the account takes part in, and receives the one that moved', async () => {
    let current = [story()]
    const { calls, transport } = transportOf(() => current)
    const { commands, runs } = commandsOf(() => ({ ok: false }))
    const { ctx, received } = contextOf(store, commands, overMcp())
    expect((await pollPmis(ctx, 'pmis', overMcp(), new AbortController().signal, transport)).received).toBe(0)
    expect(store.get(KV.pmis.status('pmis', STORY))).toEqual({ status: '11', statusName: '开发中' })
    expect(runs).toEqual([])
    current = [story({ status: 13, statusName: '待联调' }), story({ id: 2, storyName: '地址大调', status: 31, statusName: '联调中' })]
    const round = await pollPmis(ctx, 'pmis', overMcp(), new AbortController().signal, transport)
    // A story read for the first time only writes its baseline, so the one that moved is the only one received.
    expect(round.received).toBe(1)
    expect(roundError(round)).toBeUndefined()
    expect(received).toHaveLength(1)
    expect(received[0]!.meta).toMatchObject({ row: 'status', storyId: STORY, fromStatus: '11', status: '13' })
    expect(store.get(KV.pmis.status('pmis', '2'))).toEqual({ status: '31', statusName: '联调中' })
    expect(calls.count).toBe(2)
  })

  it('reads the stories of the people listed even with the account switch off', async () => {
    const peopleOnly = config({ stories: [], people: [{ person: 'o.ranfan' }],
      mcpUrl: 'https://pmis-agent/sse', mcpToken: 'token' })
    const { calls, transport } = transportOf(() => [story()])
    const { ctx, received } = contextOf(store, commandsOf(() => ({ ok: false })).commands, peopleOnly)
    expect((await pollPmis(ctx, 'pmis', peopleOnly, new AbortController().signal, transport)).received).toBe(0)
    expect(store.get(KV.pmis.status('pmis', STORY))).toEqual({ status: '11', statusName: '开发中' })
    expect(received).toEqual([])
    expect(calls.count).toBe(1)
  })

  it('asks one session for everyone watched, and reads the records it answers', async () => {
    const encoder = new TextEncoder()
    let push = (_: string) => {}
    const stream = new ReadableStream<Uint8Array>({ start(controller) { push = text => controller.enqueue(encoder.encode(text)) } })
    const requests: { name: string; arguments: unknown }[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        push('event: endpoint\ndata: /messages?sessionId=1\n\n')
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
      const body = JSON.parse(String(init.body)) as { id: number; params: { name: string; arguments: unknown } }
      requests.push(body.params)
      const page = { page: { records: [{ storyId: 145186, storyName: '等候费 std 改造', status: 11, statusName: '开发中' }] } }
      push(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id,
        result: { content: [{ type: 'text', text: JSON.stringify(page) }] } })}\n\n`)
      return new Response('{}', { status: 200 })
    })
    try {
      const stories = await new PmisMcp({ url: 'https://pmis-agent/sse', token: 'token',
        people: ['__ME__', 'o.ranfan'] }).query()
      expect(stories.map(story => String(story.id))).toEqual(['145186'])
      expect(stories[0]!.statusName).toBe('开发中')
      expect(requests).toHaveLength(1)
      expect(requests[0]!.name).toBe('query_story')
      expect(JSON.stringify(requests[0]!.arguments)).toContain('user=__ME__,o.ranfan')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a session that fails', async () => {
    const { commands } = commandsOf(() => ({ ok: false }))
    const broken = { query: async () => { throw new Error('PMIS MCP answered 401 for the stream') } }
    const { ctx } = contextOf(store, commands, overMcp())
    const round = await pollPmis(ctx, 'pmis', overMcp(), new AbortController().signal, broken)
    expect(round.failures).toHaveLength(1)
    expect(round.failures[0]).toContain('stories of __ME__')
    expect(round.failures[0]).toContain('401')
  })
})

describe('the credentials a session opens with', () => {
  it('takes the settings when they name both, and the machine pmis-mcp otherwise', async () => {
    let asked = 0
    const machine = async () => { asked += 1; return { url: 'https://local/sse', token: 'local' } }
    expect(await pmisMcpAuth({ mcpUrl: '', mcpToken: '' }, machine)).toEqual({ url: 'https://local/sse', token: 'local' })
    expect(asked).toBe(1)
    expect(await pmisMcpAuth({ mcpUrl: 'https://set/sse', mcpToken: 'set' }, machine)).toEqual({ url: 'https://set/sse', token: 'set' })
    // The settings win one field at a time, so an address alone is completed by the machine's token.
    expect(await pmisMcpAuth({ mcpUrl: 'https://set/sse', mcpToken: '' }, machine)).toEqual({ url: 'https://set/sse', token: 'local' })
    // Nothing anywhere is a configuration the round reports, not a session without credentials.
    expect(await pmisMcpAuth({ mcpUrl: '', mcpToken: '' }, async () => ({}))).toBeUndefined()
  })

  it('reads the pmis-mcp entry of the Qoder config, and nothing from a config that is absent or unreadable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pmis-mcp-'))
    const path = join(dir, 'mcp.json')
    await writeFile(path, JSON.stringify({ mcpServers: {
      'pmis-mcp': { url: 'https://pmis-agent.huolala.cn/sse', headers: { Authorization: ' abc ' } },
      other: { url: 'https://other/sse', headers: { Authorization: 'other' } },
    } }))
    expect(await machinePmisMcp(path)).toEqual({ url: 'https://pmis-agent.huolala.cn/sse', token: 'abc' })
    await writeFile(path, '{ not json')
    expect(await machinePmisMcp(path)).toEqual({})
    expect(await machinePmisMcp(join(dir, 'missing.json'))).toEqual({})
  })
})

describe('admission rows', () => {
  it('offers the status row, marked as received only while its switch is on', () => {
    const rows = pmisKind.policy!.rows!(config() as unknown as Record<string, unknown>)!
    expect(rows.map(row => row.id)).toEqual(['status'])
    expect(rows[0]!.cells).toEqual({ listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true })
    expect(pmisKind.policy!.rows!(config({ watchStatus: false }) as unknown as Record<string, unknown>)![0]!.cells.unlistedUnaddressed)
      .toBe(false)
    expect(pmisKind.scope!({ meta: { row: 'status' } }, config())).toMatchObject({ listened: true, observed: true, row: 'status' })
  })

  it('warns when reception is on but the table would ignore it, or when no story is listed', () => {
    const stored = config() as unknown as Record<string, unknown>
    const ignored = pmisKind.policy!.warnings!(stored, { allowed: [], admission: {} })
    expect(ignored).toHaveLength(1)
    expect(ignored[0]!.zh).toContain('会被直接忽略')
    expect(pmisKind.policy!.warnings!(config({ stories: [] }) as unknown as Record<string, unknown>,
      { allowed: [], admission: { status: { unlistedUnaddressed: 'inferred' } } }).map(warning => warning.zh).join(' '))
      .toContain('还没有配置要读的需求')
    const kept = pmisKind.policy!.warnings!(stored,
      { allowed: [], admission: { status: { unlistedUnaddressed: 'inferred' } } }).map(warning => warning.zh).join(' ')
    expect(kept).not.toContain('会被直接忽略')
  })

  it('declares the variables the executor reads', () => {
    const values = pmisKind.environment!.values({ config: config(), deployment: {} as never })
    expect(values).toEqual({ DSH_HLL_SUPERAGENT_PMIS_CLI: 'pmis-cli', DSH_HLL_SUPERAGENT_PMIS_ENV: 'cn-prd',
      DSH_HLL_SUPERAGENT_PMIS_STORIES: STORY, DSH_HLL_SUPERAGENT_PMIS_WATCH_MINE: 'false',
      DSH_HLL_SUPERAGENT_PMIS_PEOPLE: '' })
  })
})
