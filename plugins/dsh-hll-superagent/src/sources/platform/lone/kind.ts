/** The Lone source kind: release, Apollo and build events of the services an operator names, read through `lone-cli`. */
import { z } from 'zod'
import { apolloClusters, apolloNamespaces, appids, LONE_ENVS, loneEnvs } from '../../choices.ts'
import type { Localized, SourceKind } from '../../kind.ts'

/** The environments `lone-cli -e` accepts; the same list `src/sources/choices.ts` suggests. */
export { LONE_ENVS } from '../../choices.ts'
const ServiceSchema = z.object({ appid: z.string().trim().min(1), relType: z.enum(['1', '2']).default('2') }).strict()
const ApolloSchema = z.object({ appid: z.string().trim().min(1), namespace: z.string().trim().min(1).default('application'),
  cluster: z.string().trim().min(1).default('default') }).strict()
const unique = <T>(rows: readonly T[], name: (row: T) => string) => new Set(rows.map(name)).size === rows.length

export const LoneConfigSchema = z.object({
  cli: z.string().trim().min(1).default('lone-cli'),
  env: z.enum(LONE_ENVS).default('cn-prd'),
  services: z.array(ServiceSchema).default([]).refine(rows => unique(rows, row => `${row.appid}/${row.relType}`), 'A service is listed twice'),
  apollo: z.array(ApolloSchema).default([])
    .refine(rows => unique(rows, row => `${row.appid}/${row.namespace}/${row.cluster}`), 'A namespace is listed twice'),
  // Apollo has no read that lists its namespaces, and a service's groups are only partly known, so an operator may paste
  // the ones they use; they join the dropdowns' own suggestions. Old configurations default these to empty.
  namespacePresets: z.string().default(''),
  clusterPresets: z.string().default(''),
  watchRelease: z.boolean().default(false),
  watchApollo: z.boolean().default(false),
  watchBuild: z.boolean().default(false),
  pollSeconds: z.number().int().min(60).max(3600).default(120),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
}).strict()
export type LoneConfig = z.infer<typeof LoneConfigSchema>

/** The receiving scope each kind of event belongs to, and the switch that opens it. */
const WATCHED = { release: 'watchRelease', apollo: 'watchApollo', build: 'watchBuild' } as const
export type LoneRow = keyof typeof WATCHED
const ROWS: readonly LoneRow[] = ['release', 'apollo', 'build']
const ROW_LABEL: Record<LoneRow, Localized> = {
  release: { zh: '发布成功或失败', en: 'A release that succeeded or failed' },
  apollo: { zh: 'Apollo 配置变更', en: 'An Apollo namespace that changed' },
  build: { zh: '构建产物', en: 'A new build artifact' },
}
/** The receiving scope of a Trigger of this kind, from the `row` its Trigger records. */
export const loneRow = (meta: Record<string, unknown>): LoneRow | undefined =>
  ROWS.find(row => meta.row === row)
/** The stored configuration, or the defaults when what is stored does not parse. */
const configOf = (stored: Record<string, unknown>): LoneConfig => LoneConfigSchema.safeParse(stored).data ?? LoneConfigSchema.parse({})
/** Whether anything is switched on that has a target to read. */
export const loneReady = (config: LoneConfig): boolean =>
  (config.watchRelease && config.services.length > 0) || (config.watchBuild && config.services.length > 0)
  || (config.watchApollo && config.apollo.length > 0)

export const loneKind: SourceKind<LoneConfig> = {
  kind: 'lone',
  title: { zh: 'Lone 发布平台', en: 'Lone release platform' },
  description: {
    zh: '用 lone-cli 只读轮询 Lone 平台：发布成功或失败（含多泳道）、Apollo 配置变更、新构建产物。收到的是平台事件，没有人的消息。',
    en: 'Polls the Lone platform read-only through lone-cli: a release that succeeded or failed (swim lanes included), an Apollo namespace that changed, and a new build artifact. What arrives are platform events, not a person\'s messages.',
  },
  schema: LoneConfigSchema,
  // The environment and service suggestions come from `lone-cli`; Apollo's static lists are its usual names, and any typed value is kept.
  choices: { 'lone-envs': loneEnvs, appids, 'apollo-clusters': apolloClusters, 'apollo-namespaces': apolloNamespaces },
  fields: [
    { key: 'cli', type: 'text', label: { zh: 'Lone CLI', en: 'Lone CLI' },
      hint: { zh: '命令名或绝对路径，通常是 lone-cli。来源和执行器都用它查询平台，只读。', en: 'A command name or absolute path, usually lone-cli. Both the Source and the Executor query the platform with it, read-only.' } },
    { key: 'env', type: 'combo', choices: 'lone-envs', label: { zh: 'Lone 环境', en: 'Lone environment' },
      hint: { zh: 'lone-cli -e 的环境标识。', en: 'The environment lone-cli -e reads.' } },
    { key: 'services', type: 'rows', label: { zh: '发布服务', en: 'Release services' },
      hint: { zh: '服务名和发布方式。发布事件和构建产物都按这份列表查询；列表为空时这两项没有可读的内容。', en: 'Service names and release types. Both release events and build artifacts are read for this list; with an empty list neither has anything to read.' },
      columns: [
        { key: 'appid', type: 'combo', choices: 'appids', label: { zh: '服务名', en: 'App ID' } },
        { key: 'relType', type: 'select', label: { zh: '发布方式', en: 'Release type' },
          options: [{ value: '1', label: { zh: 'ECS', en: 'ECS' } }, { value: '2', label: { zh: 'K8S', en: 'K8S' } }] }] },
    { key: 'apollo', type: 'rows', label: { zh: 'Apollo 配置空间', en: 'Apollo namespaces' },
      hint: { zh: '服务名、分组和配置空间。分组默认 default，配置空间默认 application；泳道配置把分组写成 zone-1、zone-2。', en: 'Service name, cluster and namespace. The cluster defaults to default and the namespace to application; a swim-lane configuration names its cluster zone-1 or zone-2.' },
      columns: [
        { key: 'appid', type: 'combo', choices: 'appids', label: { zh: '服务名', en: 'App ID' } },
        { key: 'cluster', type: 'combo', choices: 'apollo-clusters', label: { zh: '分组', en: 'Cluster' } },
        { key: 'namespace', type: 'combo', choices: 'apollo-namespaces', label: { zh: '配置空间', en: 'Namespace' } }] },
    { key: 'namespacePresets', type: 'textarea', rows: 3, label: { zh: '常用配置空间', en: 'Common namespaces' },
      hint: { zh: '每行或用逗号分隔多个名称，会作为配置空间下拉的候选；例如 application、application_common、jdbc_group_dal。', en: 'One name per line or comma separated; they are suggested in the namespace dropdown, such as application, application_common, jdbc_group_dal.' } },
    { key: 'clusterPresets', type: 'textarea', rows: 3, label: { zh: '常用分组', en: 'Common clusters' },
      hint: { zh: '每行或用逗号分隔多个名称，会追加到分组下拉的候选里；例如 zone-1、zone-2、v61890。', en: 'One name per line or comma separated; they are appended to the cluster dropdown, such as zone-1, zone-2, v61890.' } },
    { key: 'watchRelease', type: 'switch', label: { zh: '接收发布成功和失败', en: 'Receive releases that succeeded or failed' },
      hint: { zh: '打开后，发布记录变成成功或失败时收到；多泳道发布在事件里写明泳道。从打开的时候开始，不读以前的。', en: 'A release record that turns successful or failed is received, and a swim-lane release names its lane. Starts when switched on; earlier ones are not read.' } },
    { key: 'watchApollo', type: 'switch', label: { zh: '接收 Apollo 配置变更', en: 'Receive Apollo configuration changes' },
      hint: { zh: '打开后，配置空间里任何一个 key 的值变了都会收到，事件里写明改了哪些 key。从打开的时候开始，不读以前的值。', en: 'Any key of a namespace whose value changed is received, and the event names the keys. Starts when switched on; earlier values are not read.' } },
    { key: 'watchBuild', type: 'switch', label: { zh: '接收构建成功', en: 'Receive successful builds' },
      hint: { zh: '打开后，发布服务列表里的服务出现新的构建产物时收到。从打开的时候开始，不读以前的。', en: 'A new build artifact of a service on the release list is received. Starts when switched on; earlier ones are not read.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' },
      hint: { zh: '每次轮询读一遍所有打开的项。', en: 'Every poll reads each item that is switched on.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报告异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次网络中断会在下一次轮询时自动重试，不必报告。', en: 'A single network interruption is retried on the next poll and need not be reported.' } },
  ],
  // What the Source observes on the platform: an event is received only while its own switch is on, and it has no sender to
  // address the agent, so the Policy's admission table decides whether it becomes a candidate.
  scope: ({ meta }, config) => {
    const row = loneRow(meta)
    return { listened: true, observed: row !== undefined && config[WATCHED[row]], ...row ? { row } : {} }
  },
  health: ['lone'],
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
      const row = (id: LoneRow) => ({ id, label: ROW_LABEL[id],
        note: config[WATCHED[id]] ? { zh: '接收', en: 'Received' } : { zh: '不接收', en: 'Not received' },
        cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: config[WATCHED[id]] } })
      return ROWS.map(row)
    },
    warnings(stored, part) {
      const config = configOf(stored)
      const admission = (part as { admission?: Record<string, Record<string, string>> }).admission ?? {}
      const names = (rows: readonly LoneRow[], language: 'zh' | 'en') => rows.map(id => ROW_LABEL[id][language]).join(language === 'zh' ? '、' : ', ')
      const ignored = ROWS.filter(id => config[WATCHED[id]] && admission[id]?.unlistedUnaddressed !== 'inferred')
      const empty = [...config.watchRelease && !config.services.length ? ['release' as const] : [],
        ...config.watchBuild && !config.services.length ? ['build' as const] : [], ...config.watchApollo && !config.apollo.length ? ['apollo' as const] : []]
      return [
        ...ignored.length ? [{ zh: `已打开接收，但接收表里「名单外 · 未 @」还不是「推断的候选」，这些事件会被直接忽略：${names(ignored, 'zh')}。`,
          en: `Reception is on, but the unlisted, unaddressed cell is not set to inferred, so these events are ignored: ${names(ignored, 'en')}.` }] : [],
        ...empty.length ? [{ zh: `已打开接收，但还没有配置要读的服务或配置空间：${names(empty, 'zh')}。`,
          en: `Reception is on, but no service or namespace is configured to read: ${names(empty, 'en')}.` }] : [],
      ]
    },
  },
  environment: {
    variables: [
      { key: 'DSH_HLL_SUPERAGENT_LONE_CLI', description: { zh: '查询 Lone 平台的命令名或绝对路径；发布记录、Apollo 配置和构建产物都只用它读', en: 'The command name or absolute path that queries the Lone platform; release records, Apollo configuration and build artifacts are read with it alone' } },
      { key: 'DSH_HLL_SUPERAGENT_LONE_ENV', description: { zh: 'Lone 环境标识，传给 lone-cli -e，例如 cn-prd', en: 'The Lone environment passed to lone-cli -e, such as cn-prd' } },
      { key: 'DSH_HLL_SUPERAGENT_LONE_APPIDS', description: { zh: '这个来源监听的服务名，逗号分隔；不在其中的服务不读', en: 'The services this Source watches, comma separated; a service outside the list is not read' } },
    ],
    values: ({ config }) => ({ DSH_HLL_SUPERAGENT_LONE_CLI: config.cli, DSH_HLL_SUPERAGENT_LONE_ENV: config.env,
      DSH_HLL_SUPERAGENT_LONE_APPIDS: [...new Set([...config.services.map(row => row.appid), ...config.apollo.map(row => row.appid)])].join(',') }),
  },
}
