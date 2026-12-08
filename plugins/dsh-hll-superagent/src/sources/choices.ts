/** Suggestions for the Source settings' searchable dropdowns (`combo` fields): short CLI reads and a few static lists. */
import { z } from 'zod'
import type { Commands } from '../infra/commands.ts'
import type { SourceContext } from './host.ts'
import type { ChoiceOption, ChoiceProvider } from './kind.ts'

/** The environments `lone-cli -e` accepts, which the Lone kind's schema also enumerates. */
export const LONE_ENVS = ['cn-stg', 'cn-pre', 'cn-prd', 'sg-stg', 'sg-pre', 'sg-prd', 'ud-prd', 'br-prd', 'de-prd', 'us-prd',
  'xl-stg', 'xl-pre', 'xl-prd', 'dev-stg'] as const

/** A provider read may take at most this long; a slow CLI leaves the dropdown empty instead of holding the panel. */
const TIMEOUT_MS = 10_000
/** How long an answer is reused for the same provider, environment and query. */
const CACHE_TTL_MS = 30_000
/** The project list is the whole membership, so it is reused far longer than one typed query. */
const PROJECTS_TTL_MS = 5 * 60_000
/** A service's groups change with its releases, and the list is read per service and environment. */
const GROUPS_TTL_MS = 60_000
/** At most this many answers are kept, so a panel left open does not grow the cache without bound. */
const CACHE_LIMIT = 200
/** The environment an appid list falls back to when the draft names none the Lone CLI accepts. */
const DEFAULT_LONE_ENV = 'cn-prd'
/** GitLab's largest page, and how many pages a project list reads before giving up on the rest. */
const GITLAB_PAGE_SIZE = 100
const GITLAB_MAX_PAGES = 5
/** How many projects an empty search shows; typing filters the whole membership instead. */
const EMPTY_QUERY_LIMIT = 50
/** The clusters Apollo usually carries; a service whose groups cannot be read still gets these. */
const APOLLO_CLUSTER_FALLBACK = ['default', 'zone-1', 'zone-2'] as const
/** The Apollo namespaces most services carry, suggested before any pasted list. */
const APOLLO_NAMESPACE_DEFAULTS = ['application', 'application_common', 'soa-timeout', 'od-route-itg', 'jdbc_group_dal'] as const
const cache = new Map<string, { at: number; ttl: number; value: unknown }>()

/** Forgets every suggestion, so a test starts from an empty cache. */
export function clearChoicesCache(): void { cache.clear() }

/** The validated `data` payload of a CLI's JSON output, or undefined when it printed something else. */
function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    const result = schema.safeParse(JSON.parse(text))
    return result.success ? result.data : undefined
  } catch { return undefined /* Not JSON; the reads that print it report their own failures. */ }
}

/** A trimmed string value, or the empty string for anything else. */
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

/** The option of one static value, named by itself. */
const options = (values: readonly string[]): ChoiceOption[] => values.map(value => ({ value, label: value }))

/** Whether `query` is empty or a case-insensitive substring of one of `values`. */
function matches(query: string, values: readonly string[]): boolean {
  const needle = query.trim().toLowerCase()
  return !needle || values.some(value => value.toLowerCase().includes(needle))
}

/** The names an operator pasted into a presets textarea: one per line, or separated by a comma, Chinese comma, enumeration or space. */
function splitPresets(value: unknown): string[] {
  return typeof value === 'string' ? value.split(/[\n,，、\s]+/).map(name => name.trim()).filter(Boolean) : []
}

/**
 * Runs a provider read unless the same (provider, environment, query) was read within the cache window.
 * `load` returns a fallback rather than throwing, so a failed CLI read is cached as no suggestions and retried once it expires.
 */
async function cached<T>(provider: string, environment: string, query: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const key = `${provider}\u0000${environment}\u0000${query}`
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < hit.ttl) return hit.value as T
  const value = await load()
  if (cache.size >= CACHE_LIMIT) {
    for (const [name, entry] of cache) if (now - entry.at >= entry.ttl) cache.delete(name)
    const oldest = cache.keys().next().value
    if (cache.size >= CACHE_LIMIT && oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { at: Date.now(), ttl, value })
  return value
}

/** The commands an argument read runs through, bounded by the provider timeout rather than the CLI transport's own. */
function bounded(ctx: SourceContext): Commands {
  try { return ctx.commands.withSignal(AbortSignal.timeout(TIMEOUT_MS)) }
  catch { return ctx.commands /* A stand-in without signals still gets its read. */ }
}

/** The GitLab CLI a project list runs: the draft's, the deployment's account, or plain `glab`. */
function gitlabCli(ctx: SourceContext, config: Record<string, unknown>): string {
  const configured = text(config.cli)
  if (configured) return configured
  try { if (ctx.configured()) return text(ctx.deployment.gitlab?.cli) || 'glab' }
  catch { /* Setup is still pending; plain glab may still find the projects. */ }
  return 'glab'
}

/** The Lone CLI an argument list runs: the Lone draft's CLI, the saved Lone Source's, or plain `lone-cli`, never the Monitor CLI. */
function loneCli(ctx: SourceContext, config: Record<string, unknown>): string {
  // A Lone configuration carries `services` and `apollo`; a Monitor one carries `appids`, and its CLI lists alarms.
  const draft = 'services' in config || 'apollo' in config ? text(config.cli) : ''
  if (draft) return draft
  try { return text(ctx.config<{ cli?: string }>('lone')?.cli) || 'lone-cli' } catch { return 'lone-cli' }
}

/** The Lone environment a list reads: the draft's when `lone-cli -e` accepts it, else the default. */
function loneEnv(config: Record<string, unknown>): string {
  const named = text(config.env)
  return (LONE_ENVS as readonly string[]).includes(named) ? named : DEFAULT_LONE_ENV
}

const GitlabProject = z.object({ path_with_namespace: z.string().trim().min(1), name: z.string().optional() })
/** A project's path and its display name, which the local filter matches. */
interface GitlabProjectOption { value: string; name: string }
/**
 * Every project the agent's account is a member of, read one page at a time and remembered for five minutes.
 * A page that fails keeps the pages already read; a failed first page leaves no suggestion at all.
 */
async function gitlabProjectList(ctx: SourceContext, config: Record<string, unknown>): Promise<GitlabProjectOption[]> {
  const cli = gitlabCli(ctx, config)
  return cached('gitlab-projects', cli, '', PROJECTS_TTL_MS, async () => {
    const projects = new Map<string, GitlabProjectOption>()
    // One timeout covers all pages, so a slow instance cannot hold the dropdown five times as long.
    const commands = bounded(ctx)
    for (let page = 1; page <= GITLAB_MAX_PAGES; page++) {
      try {
        const listed = parsed(z.array(z.unknown()),
          await commands.run(cli, ['api', `projects?membership=true&per_page=${GITLAB_PAGE_SIZE}&page=${page}`])) ?? []
        for (const item of listed) {
          const project = GitlabProject.safeParse(item)
          if (project.success) projects.set(project.data.path_with_namespace, { value: project.data.path_with_namespace, name: text(project.data.name) })
        }
        if (listed.length < GITLAB_PAGE_SIZE) break
      } catch { break }
    }
    return [...projects.values()]
  })
}

/**
 * The projects the agent's GitLab account is a member of, filtered here rather than by the instance: the instance's
 * search matches project names, so a full `namespace/project` path would suggest nothing. An empty query shows the first few.
 */
export async function gitlabProjects(query: string, config: Record<string, unknown>, ctx: SourceContext): Promise<ChoiceOption[]> {
  const projects = await gitlabProjectList(ctx, config)
  const found = projects.filter(project => matches(query, [project.value, project.name]))
  return (query.trim() ? found : found.slice(0, EMPTY_QUERY_LIMIT)).map(project => ({ value: project.value, label: project.value }))
}

/** The environments `lone-cli -e` accepts. */
export function loneEnvs(): Promise<ChoiceOption[]> {
  return Promise.resolve(options(LONE_ENVS))
}

/** The environments `monitor-cli --env` is configured with. */
export function monitorEnvs(): Promise<ChoiceOption[]> {
  return Promise.resolve(options(['cn-stg', 'cn-pre', 'cn-prd']))
}

const Appid = z.object({ service: z.string().trim().min(1), name: z.string().optional() })
/** The services the Lone account can name, read from `lone-cli appid list` and labelled by name and service. */
export async function appids(query: string, config: Record<string, unknown>, ctx: SourceContext): Promise<ChoiceOption[]> {
  const environment = loneEnv(config)
  const cli = loneCli(ctx, config)
  return cached('appids', `${environment}\u0000${cli}`, query, CACHE_TTL_MS, async () => {
    try {
      const listed = parsed(z.object({ data: z.array(z.unknown()) }), await bounded(ctx).run(cli, ['appid', 'list', '-e', environment, '-f', 'json']))?.data ?? []
      const match = query.trim().toLowerCase()
      const items = listed.flatMap(item => {
        const appid = Appid.safeParse(item)
        if (!appid.success) return []
        const { service } = appid.data
        const name = appid.data.name?.trim() || service
        return !match || service.toLowerCase().includes(match) || name.toLowerCase().includes(match) ? [{ value: service, label: `${name} (${service})` }] : []
      })
      return [...new Map(items.map(item => [item.value, item])).values()]
    } catch { return [] }
  })
}

const ApolloGroup = z.object({ hll_zone: z.string().optional(), release_version: z.string().optional(), name: z.string().optional(),
  c_name: z.string().optional() })
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A group's Chinese name for a suggestion's label: its `name` without the value in parentheses, else its `c_name`. */
function chineseName(group: z.infer<typeof ApolloGroup>, value: string): string {
  const stripped = text(group.name).replace(new RegExp(`[（(]${escapeRegExp(value)}[)）]`, 'g'), '').trim()
  if (stripped && stripped !== value) return stripped
  const other = text(group.c_name)
  return other === value ? '' : other
}
/**
 * The clusters a service's Apollo namespaces may live in: the default, the swim-lane zones its groups name, and the gray
 * release versions they run. A row without a service, or a group list that cannot be read, falls back to the usual names.
 */
async function apolloClusterList(config: Record<string, unknown>, ctx: SourceContext, row: Record<string, unknown> | undefined): Promise<ChoiceOption[]> {
  const appid = text(row?.appid)
  // Nothing names a service yet, so there is no group list to read.
  if (!appid) return options(APOLLO_CLUSTER_FALLBACK)
  const cli = loneCli(ctx, config)
  const environment = loneEnv(config)
  return cached('apollo-clusters', `${environment}\u0000${cli}\u0000${appid}`, '', GROUPS_TTL_MS, async () => {
    try {
      const listed = parsed(z.object({ data: z.object({ group_list: z.array(z.unknown()) }) }),
        await bounded(ctx).run(cli, ['group', 'list', '--appid', appid, '-e', environment, '-f', 'json']))?.data.group_list ?? []
      const found = new Map<string, ChoiceOption>([['default', { value: 'default', label: 'default' }]])
      for (const item of listed) {
        const group = ApolloGroup.safeParse(item)
        if (!group.success) continue
        // The zone is the swim-lane cluster and the release version is a gray cluster; the default is named already.
        for (const value of [text(group.data.hll_zone), text(group.data.release_version)]) {
          if (!value || value === 'default' || found.has(value)) continue
          const chinese = chineseName(group.data, value)
          found.set(value, { value, label: chinese ? `${value} (${chinese})` : value })
        }
      }
      return [...found.values()]
    } catch { return options(APOLLO_CLUSTER_FALLBACK) }
  })
}

/**
 * The clusters a namespace may be read from, filtered by the typed text; the row names the service whose groups are read,
 * and the clusters pasted into the settings follow the ones the group list names.
 */
export async function apolloClusters(query: string, config: Record<string, unknown>, ctx: SourceContext,
  row?: Record<string, unknown>): Promise<ChoiceOption[]> {
  const items = [...await apolloClusterList(config, ctx, row)]
  const seen = new Set(items.map(item => item.value))
  for (const value of splitPresets(config.clusterPresets)) {
    if (seen.has(value)) continue
    seen.add(value)
    items.push({ value, label: value })
  }
  return items.filter(item => matches(query, [item.value, item.label]))
}

/**
 * The Apollo namespaces a service may carry. Apollo has no read that lists them, so the suggestions are the common names,
 * the ones pasted into the settings, and the namespaces the configuration already names (saved rows, this row's draft).
 */
export async function apolloNamespaces(query: string, config: Record<string, unknown>, _ctx: SourceContext,
  row?: Record<string, unknown>): Promise<ChoiceOption[]> {
  const names: string[] = [...APOLLO_NAMESPACE_DEFAULTS]
  const add = (value: unknown): void => {
    const name = text(value)
    if (name && !names.includes(name)) names.push(name)
  }
  for (const name of splitPresets(config.namespacePresets)) add(name)
  const rows: unknown[] = Array.isArray(config.apollo) ? config.apollo : []
  for (const item of rows) if (item && typeof item === 'object' && !Array.isArray(item)) add((item as Record<string, unknown>).namespace)
  if (row) add(row.namespace)
  return names.filter(name => matches(query, [name])).map(value => ({ value, label: value }))
}

/** Every provider a kind may name in a field's `choices`, by name; a kind exposes the ones it uses. */
export const CHOICES: Record<string, ChoiceProvider> = { 'gitlab-projects': gitlabProjects, 'lone-envs': loneEnvs,
  'monitor-envs': monitorEnvs, appids, 'apollo-clusters': apolloClusters, 'apollo-namespaces': apolloNamespaces }
