/** The PMIS source kind: the status flow of the stories an operator names or the people it watches, read through `pmis-cli`
 * and, for the stories those people take part in, over PMIS MCP. */
import { z } from 'zod'
import type { Localized, SourceKind } from '../../kind.ts'

/** The environments `pmis-cli --env` accepts. */
export const PMIS_ENVS = ['cn-stg', 'cn-pre', 'cn-prd', 'sg-stg', 'sg-pre', 'sg-prd'] as const
/** The PMIS web each environment's story links open in. */
export const PMIS_WEB: Readonly<Record<string, string>> = {
  'cn-stg': 'https://pmis-stg.huolala.cn', 'cn-pre': 'https://pmis-pre.huolala.cn', 'cn-prd': 'https://pmis.huolala.cn',
  'sg-stg': 'https://pmis-sg-stg.huolala.cn', 'sg-pre': 'https://pmis-sg-pre.huolala.cn', 'sg-prd': 'https://pmis-sg.huolala.cn',
}

/**
 * The story id in what a person pastes into the settings: the id itself, or a PMIS detail URL that carries it. Anything else
 * is not a story, so such a row is left out of a round rather than read as some other story.
 */
export function storyIdOf(value: string | null | undefined): string | undefined {
  const text = value?.trim() ?? ''
  const fromUrl = /[?&]storyId=([0-9]+)/.exec(text)
  if (fromUrl) return fromUrl[1]
  return /^[0-9]+$/.test(text) ? text : undefined
}

/** The detail URL of one story, as PMIS itself builds it. */
export const storyUrl = (env: string, projectId: string, storyId: string): string =>
  `${PMIS_WEB[env] ?? PMIS_WEB['cn-prd']}/project/detail/story/story-detail?projectId=${projectId}&storyId=${storyId}`

const StorySchema = z.object({ story: z.string().trim().min(1) }).strict()
const PersonRowSchema = z.object({ person: z.string().trim().min(1) }).strict()
const unique = <T>(rows: readonly T[], name: (row: T) => string) => new Set(rows.map(name)).size === rows.length

export const PmisConfigSchema = z.object({
  cli: z.string().trim().min(1).default('pmis-cli'),
  env: z.enum(PMIS_ENVS).default('cn-prd'),
  stories: z.array(StorySchema).default([])
    .refine((rows: readonly { story: string }[]) => unique(rows, row => storyIdOf(row.story) ?? row.story), 'A story is listed twice'),
  watchStatus: z.boolean().default(false),
  watchMine: z.boolean().default(false),
  people: z.array(PersonRowSchema).default([]),
  mcpUrl: z.string().trim().default(''),
  mcpToken: z.string().trim().default(''),
  pollSeconds: z.number().int().min(60).max(3600).default(120),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
}).strict()
export type PmisConfig = z.infer<typeof PmisConfigSchema>

/** The receiving scope each kind of event belongs to, and the switch that opens it. */
const WATCHED = { status: 'watchStatus' } as const
export type PmisRow = keyof typeof WATCHED
const ROWS: readonly PmisRow[] = ['status']
const ROW_LABEL: Record<PmisRow, Localized> = {
  status: { zh: '需求状态流转', en: 'A story that moved to another status' },
}
/** The receiving scope of a Trigger of this kind, from the `row` its Trigger records. */
export const pmisRow = (meta: Record<string, unknown>): PmisRow | undefined =>
  ROWS.find(row => meta.row === row)
/** The stored configuration, or the defaults when what is stored does not parse. */
const configOf = (stored: Record<string, unknown>): PmisConfig => PmisConfigSchema.safeParse(stored).data ?? PmisConfigSchema.parse({})
/** The stories a round can read: the rows that name one. */
export const pmisStories = (config: PmisConfig): string[] =>
  [...new Set(config.stories.flatMap(row => { const id = storyIdOf(row.story); return id ? [id] : [] }))]
/** The people whose stories are watched besides the account itself, as the settings wrote them. */
export const pmisPeople = (config: PmisConfig): string[] =>
  [...new Set(config.people.map(row => row.person.trim()).filter(Boolean))]
/** The `user=` condition the list is filtered by: the account itself when its switch is on, and everyone listed. */
export const pmisWatchers = (config: PmisConfig): string[] =>
  [...new Set([...(config.watchMine ? ['__ME__'] : []), ...pmisPeople(config)])]
/**
 * Whether anything is switched on that has a story to read: one listed, or the stories of the account and the people watched
 * over MCP. Whether a session can open is decided by the round, which knows this machine's own `pmis-mcp` too.
 */
export const pmisReady = (config: PmisConfig): boolean => config.watchStatus
  && (pmisStories(config).length > 0 || pmisWatchers(config).length > 0)

export const pmisKind: SourceKind<PmisConfig> = {
  kind: 'pmis',
  title: { zh: 'PMIS 需求平台', en: 'PMIS stories' },
  description: {
    zh: '只读轮询 PMIS：列出的需求，或自动盯的、我（及指定的人）参与的需求流转到另一个状态时收到。收到的是平台事件，没有人的消息。',
    en: 'Polls PMIS read-only: a listed story, or one the account (or a person it names) takes part in, that moved to another status. What arrives are platform events, not a person\'s messages.',
  },
  schema: PmisConfigSchema,
  fields: [
    { key: 'cli', type: 'text', label: { zh: 'PMIS CLI', en: 'PMIS CLI' },
      hint: { zh: '命令名或绝对路径，通常是 pmis-cli。它读 PMIS 的接口并用本机已登录的账号鉴权，只读。', en: 'A command name or absolute path, usually pmis-cli. It reads the PMIS API with the account already logged in on this machine, read-only.' } },
    { key: 'env', type: 'select', label: { zh: 'PMIS 环境', en: 'PMIS environment' },
      options: PMIS_ENVS.map(value => ({ value, label: { zh: value, en: value } })),
      hint: { zh: 'pmis-cli --env 的环境标识，需求也从这个环境读。', en: 'The environment pmis-cli --env reads, and the one the stories are read from.' } },
    { key: 'stories', type: 'rows', label: { zh: '监听的需求', en: 'Watched stories' },
      hint: { zh: '粘需求详情页的链接，或直接填需求 id。列表为空时没有可读的内容。', en: 'Paste a story detail URL, or the story id itself. With an empty list there is nothing to read.' },
      columns: [{ key: 'story', type: 'text', label: { zh: '需求链接或 id', en: 'Story URL or id' } }] },
    { key: 'watchStatus', type: 'switch', label: { zh: '接收需求状态流转', en: 'Receive stories that moved to another status' },
      hint: { zh: '打开后，列表里的需求流转到另一个状态时收到，事件里写明从哪个状态到哪个状态。从打开的时候开始，不读以前的状态。', en: 'A listed story that moved to another status is received, and the event names the status it came from. Starts when switched on; earlier statuses are not read.' } },
    { key: 'watchMine', type: 'switch', label: { zh: '自动盯我参与的需求', en: 'Watch the stories I take part in' },
      hint: { zh: '打开后不用填需求 id：每轮通过 PMIS MCP 查询我参与的需求，状态变了就收到。地址和令牌留空时用本机已配好的 pmis-mcp。', en: 'Nothing has to be listed: each round asks PMIS over MCP for the stories this account takes part in, and receives the ones that moved. An empty address and token use the pmis-mcp this machine already carries.' } },
    { key: 'people', type: 'rows', label: { zh: '还要盯谁的需求', en: 'Whose stories to watch as well' },
      hint: { zh: '只影响通过 MCP 的查询：填 englishName 或中文名，与「我参与的」一起查；关掉「自动盯我参与的需求」时，这里填谁就只看谁。', en: 'Only the MCP query: an englishName or Chinese name, read together with your own stories; with the automatic watch off, only these people are read.' },
      columns: [{ key: 'person', type: 'text', label: { zh: 'englishName 或中文名', en: 'englishName or Chinese name' } }] },
    { key: 'mcpUrl', type: 'text', advanced: true, label: { zh: 'PMIS MCP 地址', en: 'PMIS MCP address' },
      hint: { zh: '一般留空：留空时用本机 ~/.qoder/mcp.json 里 pmis-mcp 的地址。只在本机没有时填，形如 https://<pmis-agent>/sse；地址与令牌只存在本机状态里。', en: 'Usually empty: an empty field uses the address of this machine\'s `pmis-mcp` in ~/.qoder/mcp.json. Fill it only when the machine has none, such as https://<pmis-agent>/sse; the address and token stay in this machine\'s state.' } },
    { key: 'mcpToken', type: 'text', advanced: true, label: { zh: 'PMIS MCP 令牌', en: 'PMIS MCP token' },
      hint: { zh: '一般留空：留空时用本机 ~/.qoder/mcp.json 里 pmis-mcp 的 Authorization。填的是你在 PMIS 的身份，不要提交到仓库。', en: 'Usually empty: an empty field uses the Authorization of this machine\'s `pmis-mcp`. A filled value is your PMIS identity, so it must not be committed.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: '每次轮询把列表里的需求各读一遍。', en: 'Every poll reads each listed story once.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
  ],
  // What the Source observes on the platform: an event is received only while its own switch is on, and it has no sender to
  // address the agent, so the Policy's admission table decides whether it becomes a candidate.
  scope: ({ meta }, config) => {
    const row = pmisRow(meta)
    return { listened: true, observed: row !== undefined && config[WATCHED[row]], ...row ? { row } : {} }
  },
  health: ['pmis'],
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().trim().min(1) }).strict()).default([]) }).strict(),
    // No human sender exists on this Source, so there is no list of people who may originate work to edit.
    fields: [],
    explicit: {
      zh: '这个来源收到的都是平台事件，没有人的消息，也没有 @ 智能体的说法；只有「名单外 · 未 @」这一格决定事件是否成为候选。',
      en: 'Everything this Source receives is a platform event: there is no person\'s message and nothing addresses the agent, so only the unlisted, unaddressed cell decides whether an event becomes a candidate.',
    },
    rows(stored) {
      const config = configOf(stored)
      const row = (id: PmisRow) => ({ id, label: ROW_LABEL[id],
        note: config[WATCHED[id]] ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
        cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: config[WATCHED[id]] } })
      return ROWS.map(row)
    },
    warnings(stored, part) {
      const config = configOf(stored)
      const admission = (part as { admission?: Record<string, Record<string, string>> }).admission ?? {}
      const names = (rows: readonly PmisRow[], language: 'zh' | 'en') => rows.map(id => ROW_LABEL[id][language]).join(language === 'zh' ? '、' : ', ')
      const ignored = ROWS.filter(id => config[WATCHED[id]] && admission[id]?.unlistedUnaddressed !== 'inferred')
      return [
        ...ignored.length ? [{ zh: `已打开接收，但接收表里「名单外 · 未 @」还不是「推断的候选」，这些事件会被直接忽略：${names(ignored, 'zh')}。`,
          en: `Reception is on, but the unlisted, unaddressed cell is not set to inferred, so these events are ignored: ${names(ignored, 'en')}.` }] : [],
        ...config.watchStatus && !pmisStories(config).length && !pmisWatchers(config).length ? [{ zh: '已打开接收，但还没有配置要读的需求。',
          en: 'Reception is on, but no story is configured to read.' }] : [],
      ]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_HLL_SUPERAGENT_PMIS_CLI', description: { zh: '查询 PMIS 的命令名或绝对路径；需求只用它读', en: 'The command name or absolute path that queries PMIS; stories are read with it alone' } },
      { key: 'DSH_HLL_SUPERAGENT_PMIS_ENV', description: { zh: 'PMIS 环境标识，传给 pmis-cli --env，例如 cn-prd', en: 'The PMIS environment passed to pmis-cli --env, such as cn-prd' } },
      { key: 'DSH_HLL_SUPERAGENT_PMIS_STORIES', description: { zh: '这个来源监听的需求 id，逗号分隔；不在其中的需求不读', en: 'The stories this Source watches, comma separated; a story outside the list is not read' } },
      { key: 'DSH_HLL_SUPERAGENT_PMIS_WATCH_MINE', description: { zh: '是否通过 MCP 自动盯我参与的需求；它不由执行器调用，只是让提示里知道这一环开着', en: 'Whether the account\'s own stories are watched over MCP; the executor does not call it, the prompts just see that this part is on' } },
      { key: 'DSH_HLL_SUPERAGENT_PMIS_PEOPLE', description: { zh: '除我之外还盯哪些人的需求，逗号分隔', en: 'The people whose stories are watched besides the account itself, comma separated' } },
    ],
    values: ({ config }) => ({ DSH_HLL_SUPERAGENT_PMIS_CLI: config.cli, DSH_HLL_SUPERAGENT_PMIS_ENV: config.env,
      DSH_HLL_SUPERAGENT_PMIS_STORIES: pmisStories(config).join(','), DSH_HLL_SUPERAGENT_PMIS_WATCH_MINE: String(config.watchMine),
      DSH_HLL_SUPERAGENT_PMIS_PEOPLE: pmisPeople(config).join(',') }),
  },
}
