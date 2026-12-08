/** The Monitor source kind: alarms and recoveries of the services an operator names, read through `monitor-cli`. */
import { z } from 'zod'
import { appids, monitorEnvs } from '../../choices.ts'
import type { Localized, SourceKind } from '../../kind.ts'

const unique = <T>(rows: readonly T[], name: (row: T) => string) => new Set(rows.map(name)).size === rows.length

export const MonitorConfigSchema = z.object({
  cli: z.string().trim().min(1).default('monitor-cli'),
  env: z.string().trim().min(1).default('cn-prd'),
  appids: z.array(z.object({ appid: z.string().trim().min(1) }).strict()).default([])
    .refine(rows => unique(rows, row => row.appid), 'A service is listed twice'),
  severity: z.enum(['', 'p0', 'p1', 'p2']).default(''),
  watchAlarms: z.boolean().default(false),
  watchRecoveries: z.boolean().default(false),
  pollSeconds: z.number().int().min(60).max(3600).default(120),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
}).strict()
export type MonitorConfig = z.infer<typeof MonitorConfigSchema>

/** The receiving scope each kind of event belongs to, and the switch that opens it. */
const WATCHED = { alarm: 'watchAlarms', recovery: 'watchRecoveries' } as const
export type MonitorRow = keyof typeof WATCHED
const ROWS: readonly MonitorRow[] = ['alarm', 'recovery']
const ROW_LABEL: Record<MonitorRow, Localized> = {
  alarm: { zh: '告警触发', en: 'An alarm that started firing' },
  recovery: { zh: '告警恢复', en: 'An alarm that recovered' },
}
/** The receiving scope of a Trigger of this kind, from the `row` its Trigger records. */
export const monitorRow = (meta: Record<string, unknown>): MonitorRow | undefined =>
  ROWS.find(row => meta.row === row)
/** The stored configuration, or the defaults when what is stored does not parse. */
const configOf = (stored: Record<string, unknown>): MonitorConfig => MonitorConfigSchema.safeParse(stored).data ?? MonitorConfigSchema.parse({})
/** Whether anything is switched on. */
export const monitorReady = (config: MonitorConfig): boolean => config.watchAlarms || config.watchRecoveries

export const monitorKind: SourceKind<MonitorConfig> = {
  kind: 'monitor',
  title: { zh: 'Monitor 告警平台', en: 'Monitor alarm platform' },
  description: {
    zh: '用 monitor-cli 只读轮询告警平台：告警触发和告警恢复。收到的是平台事件，没有人的消息。',
    en: 'Polls the alarm platform read-only through monitor-cli: an alarm that started firing and an alarm that recovered. What arrives are platform events, not a person\'s messages.',
  },
  schema: MonitorConfigSchema,
  // The environment is a static list of the platform's; the services are the Lone account's, as the alarm platform names them the same way.
  choices: { 'monitor-envs': monitorEnvs, appids },
  fields: [
    { key: 'cli', type: 'text', label: { zh: 'Monitor CLI', en: 'Monitor CLI' },
      hint: { zh: '命令名或绝对路径，通常是 monitor-cli。来源和执行器都用它查询告警，只读。', en: 'A command name or absolute path, usually monitor-cli. Both the Source and the Executor query alarms with it, read-only.' } },
    { key: 'env', type: 'combo', choices: 'monitor-envs', label: { zh: 'Monitor 环境', en: 'Monitor environment' },
      hint: { zh: 'monitor-cli --env 的环境标识，例如 cn-prd。', en: 'The environment monitor-cli --env reads, such as cn-prd.' } },
    { key: 'appids', type: 'rows', label: { zh: '告警服务', en: 'Alarm services' },
      hint: { zh: '要读告警的服务名。列表为空时读账号能看到的全部告警，量可能很大。', en: 'The services whose alarms are read. With an empty list every alarm the account can see is read, which may be a lot.' },
      columns: [{ key: 'appid', type: 'combo', choices: 'appids', label: { zh: '服务名', en: 'App ID' } }] },
    { key: 'severity', type: 'select', label: { zh: '告警级别', en: 'Alarm severity' },
      options: [{ value: '', label: { zh: '全部', en: 'All' } }, { value: 'p0', label: { zh: 'P0', en: 'P0' } },
        { value: 'p1', label: { zh: 'P1', en: 'P1' } }, { value: 'p2', label: { zh: 'P2', en: 'P2' } }],
      hint: { zh: '只读这个级别的告警。', en: 'Only alarms of this severity are read.' } },
    { key: 'watchAlarms', type: 'switch', label: { zh: '接收告警触发', en: 'Receive alarms that start firing' },
      hint: { zh: '打开后，窗口里新出现的告警会收到，恢复后再次触发的也会收到。从打开的时候开始，不读以前的。', en: 'An alarm that appears in the window is received, and so is one that fires again after recovering. Starts when switched on; earlier ones are not read.' } },
    { key: 'watchRecoveries', type: 'switch', label: { zh: '接收告警恢复', en: 'Receive alarms that recover' },
      hint: { zh: '打开后，收到过触发事件的告警恢复时收到。', en: 'An alarm whose firing was received is received again when it recovers.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: '每次轮询读一遍告警。读取的时间窗是间隔的三倍，至少五分钟，重复的告警不会重复收到。', en: 'Every poll reads the alarms once. The window read is three times the interval and at least five minutes, so an alarm read twice is received once.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
  ],
  // What the Source observes on the platform: an event is received only while its own switch is on, and it has no sender to
  // address the agent, so the Policy's admission table decides whether it becomes a candidate.
  scope: ({ meta }, config) => {
    const row = monitorRow(meta)
    return { listened: true, observed: row !== undefined && config[WATCHED[row]], ...row ? { row } : {} }
  },
  health: ['monitor'],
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
      const row = (id: MonitorRow) => ({ id, label: ROW_LABEL[id],
        note: config[WATCHED[id]] ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
        cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: config[WATCHED[id]] } })
      return ROWS.map(row)
    },
    warnings(stored, part) {
      const config = configOf(stored)
      const admission = (part as { admission?: Record<string, Record<string, string>> }).admission ?? {}
      const names = (rows: readonly MonitorRow[], language: 'zh' | 'en') => rows.map(id => ROW_LABEL[id][language]).join(language === 'zh' ? '、' : ', ')
      const ignored = ROWS.filter(id => config[WATCHED[id]] && admission[id]?.unlistedUnaddressed !== 'inferred')
      return ignored.length ? [{ zh: `已打开接收，但接收表里「名单外 · 未 @」还不是「推断的候选」，这些事件会被直接忽略：${names(ignored, 'zh')}。`,
        en: `Reception is on, but the unlisted, unaddressed cell is not set to inferred, so these events are ignored: ${names(ignored, 'en')}.` }] : []
    },
  },
  environment: {
    variables: [
      { key: 'DSH_HLL_SUPERAGENT_MONITOR_CLI', description: { zh: '查询告警平台的命令名或绝对路径；告警只用它读', en: 'The command name or absolute path that queries the alarm platform; alarms are read with it alone' } },
      { key: 'DSH_HLL_SUPERAGENT_MONITOR_ENV', description: { zh: 'Monitor 环境标识，传给 monitor-cli --env，例如 cn-prd', en: 'The Monitor environment passed to monitor-cli --env, such as cn-prd' } },
      { key: 'DSH_HLL_SUPERAGENT_MONITOR_APPIDS', description: { zh: '这个来源监听的服务名，逗号分隔；为空表示账号能看到的全部', en: 'The services this Source watches, comma separated; empty means everything the account can see' } },
    ],
    values: ({ config }) => ({ DSH_HLL_SUPERAGENT_MONITOR_CLI: config.cli, DSH_HLL_SUPERAGENT_MONITOR_ENV: config.env,
      DSH_HLL_SUPERAGENT_MONITOR_APPIDS: config.appids.map(row => row.appid).join(',') }),
  },
}
