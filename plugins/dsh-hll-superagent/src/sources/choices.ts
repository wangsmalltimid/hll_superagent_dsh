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
/** At most this many answers are kept, so a panel left open does not grow the cache without bound. */
const CACHE_LIMIT = 200
/** The environment an appid list falls back to when the draft names none the Lone CLI accepts. */
const DEFAULT_LONE_ENV = 'cn-prd'
const cache = new Map<string, { at: number; items: ChoiceOption[] }>()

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

/**
 * Runs a provider read unless the same (provider, environment, query) was answered within the cache window.
 * `load` returns `[]` rather than throwing, so a failed CLI read is cached as no suggestions and retried once it expires.
 */
async function cached(provider: string, environment: string, query: string, load: () => Promise<ChoiceOption[]>): Promise<ChoiceOption[]> {
  const key = `${provider}\u0000${environment}\u0000${query}`
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.items
  const items = await load()
  if (cache.size >= CACHE_LIMIT) {
    for (const [name, entry] of cache) if (now - entry.at >= CACHE_TTL_MS) cache.delete(name)
    const oldest = cache.keys().next().value
    if (cache.size >= CACHE_LIMIT && oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { at: Date.now(), items })
  return items
}

/** The commands an argument read runs through, bounded by the provider timeout rather than the CLI transport's own. */
function bounded(ctx: SourceContext): Commands {
  try { return ctx.commands.withSignal(AbortSignal.timeout(TIMEOUT_MS)) }
  catch { return ctx.commands /* A stand-in without signals still gets its read. */ }
}

/** The GitLab CLI a project search runs: the draft's, the deployment's account, or plain `glab`. */
function gitlabCli(ctx: SourceContext, config: Record<string, unknown>): string {
  const configured = text(config.cli)
  if (configured) return configured
  try { if (ctx.configured()) return text(ctx.deployment.gitlab?.cli) || 'glab' }
  catch { /* Setup is still pending; plain glab may still find the projects. */ }
  return 'glab'
}

/** The Lone CLI an appid list runs: the Lone draft's CLI, the saved Lone Source's, or plain `lone-cli` never the Monitor CLI. */
function appidCli(ctx: SourceContext, config: Record<string, unknown>): string {
  // A Lone configuration carries `services` and `apollo`; a Monitor one carries `appids`, and its CLI lists alarms.
  const draft = 'services' in config || 'apollo' in config ? text(config.cli) : ''
  if (draft) return draft
  try { return text(ctx.config<{ cli?: string }>('lone')?.cli) || 'lone-cli' } catch { return 'lone-cli' }
}

const GitlabProject = z.object({ path_with_namespace: z.string().trim().min(1) })
/** The projects the agent's GitLab account is a member of, searched on the instance and named by `namespace/project`. */
export async function gitlabProjects(query: string, config: Record<string, unknown>, ctx: SourceContext): Promise<ChoiceOption[]> {
  const cli = gitlabCli(ctx, config)
  return cached('gitlab-projects', cli, query, async () => {
    try {
      const path = `projects?membership=true&search=${encodeURIComponent(query.trim())}&per_page=20&order_by=last_activity_at`
      const listed = parsed(z.array(z.unknown()), await bounded(ctx).run(cli, ['api', path])) ?? []
      const items = listed.flatMap(item => {
        const project = GitlabProject.safeParse(item)
        return project.success ? [{ value: project.data.path_with_namespace, label: project.data.path_with_namespace }] : []
      })
      return [...new Map(items.map(item => [item.value, item])).values()]
    } catch { return [] }
  })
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
  const named = text(config.env)
  const environment = (LONE_ENVS as readonly string[]).includes(named) ? named : DEFAULT_LONE_ENV
  const cli = appidCli(ctx, config)
  return cached('appids', `${environment}\u0000${cli}`, query, async () => {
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

/** The Apollo clusters a namespace may be read from; `zone-1` and `zone-2` are the swim lanes. */
export function apolloClusters(): Promise<ChoiceOption[]> {
  return Promise.resolve(options(['default', 'zone-1', 'zone-2']))
}

/** The Apollo namespaces an application usually carries. */
export function apolloNamespaces(): Promise<ChoiceOption[]> {
  return Promise.resolve(options(['application']))
}

/** Every provider a kind may name in a field's `choices`, by name; a kind exposes the ones it uses. */
export const CHOICES: Record<string, ChoiceProvider> = { 'gitlab-projects': gitlabProjects, 'lone-envs': loneEnvs,
  'monitor-envs': monitorEnvs, appids, 'apollo-clusters': apolloClusters, 'apollo-namespaces': apolloNamespaces }
