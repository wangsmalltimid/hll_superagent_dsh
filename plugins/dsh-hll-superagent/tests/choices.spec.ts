/**
 * The suggestions of the Source settings' searchable dropdowns: the GitLab membership list and the Lone services and
 * groups read through their CLIs, the static platform names, the namespaces the configuration already names, and the
 * fields the Source kinds wire to them.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { Deployment } from '../src/deployment.ts'
import type { Commands } from '../src/infra/commands.ts'
import { apolloClusters, apolloNamespaces, appids, clearChoicesCache, gitlabProjects, loneEnvs, monitorEnvs } from '../src/sources/choices.ts'
import type { SourceContext } from '../src/sources/host.ts'
import type { FieldSpec, SourceKind } from '../src/sources/kind.ts'
import { gitlabKind } from '../src/sources/gitlab.ts'
import { LONE_ENVS, loneKind } from '../src/sources/platform/lone/kind.ts'
import { monitorKind } from '../src/sources/platform/monitor/kind.ts'
import { testChatDeployment, testDeployment, testGitlabDeployment } from './fixtures/deployment.ts'

const SERVICE = 'bfe-pricing-simulate-svc'
interface Runs { program: string; args: string[] }
/** A `Commands` stand-in: `run` answers from `answer`, and every call is recorded. */
function commandsOf(answer: (program: string, args: string[]) => unknown): { commands: Commands; runs: Runs[] } {
  const runs: Runs[] = []
  const commands = {
    run: async (program: string, args: string[]) => {
      runs.push({ program, args })
      const result = answer(program, args)
      if (result instanceof Error) throw result
      return typeof result === 'string' ? result : JSON.stringify(result)
    },
    withSignal: () => commands,
  } as unknown as Commands
  return { commands, runs }
}
/** A `SourceContext` over the given commands, saved configurations and deployment. */
function contextOf(commands: Commands, configs: Record<string, Record<string, unknown>> = {}, deployment: Deployment = testChatDeployment()): SourceContext {
  return {
    commands,
    config: <C extends Record<string, unknown>>(id: string) => configs[id] as C | undefined,
    configured: () => true,
    deployment,
  } as unknown as SourceContext
}
const values = (items: { value: string }[]): string[] => items.map(item => item.value)
const plain = (list: readonly string[]) => list.map(value => ({ value, label: value }))

beforeEach(() => { clearChoicesCache() })

describe('static suggestions', () => {
  it('offers the Lone and Monitor environments without a CLI, and the usual clusters and default namespace without a read', async () => {
    expect(await loneEnvs()).toEqual(plain(LONE_ENVS))
    expect(await monitorEnvs()).toEqual(plain(['cn-stg', 'cn-pre', 'cn-prd']))
    const { commands, runs } = commandsOf(() => { throw new Error('no read expected') })
    const ctx = contextOf(commands)
    // Without a row service there is no group list to read, so only the usual clusters are suggested.
    expect(await apolloClusters('', {}, ctx)).toEqual(plain(['default', 'zone-1', 'zone-2']))
    expect(await apolloNamespaces('', {}, ctx)).toEqual(plain(['application', 'application_common', 'soa-timeout', 'od-route-itg',
      'jdbc_group_dal']))
    expect(runs).toEqual([])
  })
})

describe('the GitLab projects', () => {
  const projects = [
    { value: 'group-biz-platform/bfe-pricing-ai-svc', name: '计价AI服务' },
    ...Array.from({ length: 120 }, (_, index) => ({ value: `group-other/other-${index}-svc`, name: `其它服务 ${index}` })),
  ]
  const pageOf = (args: string[]): number => Number(/[?&]page=(\d+)/.exec(args[1] ?? '')?.[1] ?? 1)
  /** One page of the fake membership list, as `glab api projects?…page=N` prints it. */
  const page = (args: string[]): { path_with_namespace: string; name: string }[] => {
    const start = (pageOf(args) - 1) * 100
    return projects.slice(start, start + 100).map(item => ({ path_with_namespace: item.value, name: item.name }))
  }

  it('reads every membership page once, then filters locally by path or name and keeps free text usable', async () => {
    const { commands, runs } = commandsOf((_program, args) => page(args))
    const ctx = contextOf(commands, {}, testGitlabDeployment())
    const config = { cli: '/opt/bin/glab-agent' }
    // The instance's own search misses a full namespace/project path; the local filter matches it.
    expect(await gitlabProjects('group-biz-platform/bfe-pricing-ai-svc', config, ctx))
      .toEqual([{ value: 'group-biz-platform/bfe-pricing-ai-svc', label: 'group-biz-platform/bfe-pricing-ai-svc' }])
    // A fragment and a project display name match too.
    expect(values(await gitlabProjects('bfe-pricing', config, ctx))).toContain('group-biz-platform/bfe-pricing-ai-svc')
    expect(values(await gitlabProjects('计价AI', config, ctx))).toEqual(['group-biz-platform/bfe-pricing-ai-svc'])
    // An empty query shows the first few of the whole membership.
    expect(await gitlabProjects('', config, ctx)).toHaveLength(50)
    expect(runs.map(run => run.args[1])).toEqual(['projects?membership=true&per_page=100&page=1',
      'projects?membership=true&per_page=100&page=2'])
    expect(runs[0]!.program).toBe('/opt/bin/glab-agent')
    // Every typed query above came from the same remembered membership list.
    expect(runs).toHaveLength(2)
  })

  it('stops after five pages of projects', async () => {
    const many = Array.from({ length: 600 }, (_, index) => ({ value: `group/many-${index}-svc`, name: `Many ${index}` }))
    const { commands, runs } = commandsOf((_program, args) => {
      const start = (pageOf(args) - 1) * 100
      return many.slice(start, start + 100).map(item => ({ path_with_namespace: item.value, name: item.name }))
    })
    expect(await gitlabProjects('many-450', {}, contextOf(commands))).toEqual([{ value: 'group/many-450-svc', label: 'group/many-450-svc' }])
    expect(runs).toHaveLength(5)
  })

  it('falls back to the deployment\'s GitLab CLI, then to glab, and suggests nothing when the instance refuses the read', async () => {
    const deployed = commandsOf(() => [])
    expect(await gitlabProjects('first', {}, contextOf(deployed.commands, {}, testGitlabDeployment()))).toEqual([])
    expect(deployed.runs[0]!.program).toBe('/bin/false')
    const fallback = commandsOf(() => [])
    expect(await gitlabProjects('second', {}, contextOf(fallback.commands))).toEqual([])
    expect(fallback.runs[0]!.program).toBe('glab')
    const failing = commandsOf(() => new Error('glab: HTTP 401 Unauthorized'))
    expect(await gitlabProjects('third', {}, contextOf(failing.commands))).toEqual([])
  })
})

describe('the Lone services', () => {
  it('reads them through lone-cli appid list, filtering by text case-insensitively and labelling name and service', async () => {
    const { commands, runs } = commandsOf(() => ({ data: [
      { service: 'bfe-pricing-simulate-svc', name: '测算服务' },
      { service: 'bfe-pricing-calc-svc', name: '计算服务' },
      { service: 'group-platform' },
    ] }))
    const ctx = contextOf(commands, { lone: { cli: '/opt/bin/lone-cli' } })
    // A Lone draft carries `services`/`apollo`, so its own CLI wins over the saved Source's.
    expect(await appids('SIMULATE', { env: 'cn-prd', cli: '/opt/bin/lone-cli-draft', services: [] }, ctx)).toEqual([{ value: 'bfe-pricing-simulate-svc',
      label: '测算服务 (bfe-pricing-simulate-svc)' }])
    expect(runs).toEqual([{ program: '/opt/bin/lone-cli-draft', args: ['appid', 'list', '-e', 'cn-prd', '-f', 'json'] }])
    // A service the platform names no display name for is labelled by itself.
    expect(await appids('group', { env: 'cn-prd', services: [] }, ctx)).toEqual([{ value: 'group-platform',
      label: 'group-platform (group-platform)' }])
    expect(runs[1]!.program).toBe('/opt/bin/lone-cli')
  })

  it('reads appids with a Lone environment and the Lone CLI even when the draft belongs to the Monitor kind', async () => {
    const { commands, runs } = commandsOf(() => ({ data: [] }))
    const ctx = contextOf(commands, { lone: { cli: '/opt/bin/lone-cli' } }, testDeployment())
    // A Monitor configuration names monitor-cli and a Monitor environment; the appid list is still lone-cli's.
    await appids('', { cli: 'monitor-cli', env: 'nowhere', appids: [] }, ctx)
    expect(runs[0]).toEqual({ program: '/opt/bin/lone-cli', args: ['appid', 'list', '-e', 'cn-prd', '-f', 'json'] })
    const alone = commandsOf(() => ({ data: [] }))
    await appids('', { cli: 'monitor-cli', env: 'cn-stg', appids: [] }, contextOf(alone.commands))
    expect(alone.runs[0]).toEqual({ program: 'lone-cli', args: ['appid', 'list', '-e', 'cn-stg', '-f', 'json'] })
  })

  it('suggests nothing when lone-cli fails, and reuses an answer for the same environment and query for a short while', async () => {
    const failing = commandsOf(() => new Error('lone-cli: command not found'))
    expect(await appids('', { env: 'cn-prd' }, contextOf(failing.commands))).toEqual([])
    const { commands, runs } = commandsOf(() => ({ data: [{ service: 'bfe-pricing-simulate-svc', name: '测算服务' }] }))
    const ctx = contextOf(commands)
    await appids('', { env: 'sg-prd' }, ctx)
    await appids('', { env: 'sg-prd' }, ctx)
    expect(runs).toHaveLength(1)
    await appids('bfe', { env: 'sg-prd' }, ctx)
    expect(runs).toHaveLength(2)
  })
})

describe('the Apollo clusters', () => {
  /** `lone-cli group list` as the instance prints it: swim lanes, then gray releases; one sample is abbreviated. */
  const groups = { data: { group_list: [
    { c_name: '默认分组', e_name: 'k8s-default', name: '泳道一(zone-1)', hll_zone: 'zone-1', release_version: 'default' },
    { c_name: '泳道二', e_name: 'zone-2', name: '泳道二(zone-2)-未开启多泳道逻辑', hll_zone: 'zone-2', release_version: '' },
    { c_name: 'k8s灰度计划', e_name: 'v61890', name: 'v61890', hll_zone: 'zone-1', release_version: 'v61890' },
    { c_name: 'k8s灰度计划', e_name: 'v78266', name: 'v78266', hll_zone: 'zone-1', release_version: 'v78266' },
  ], rel_type: 'k8s' }, ok: true }

  it('reads the row service\'s groups into the default, its swim lanes and its gray release versions', async () => {
    const { commands, runs } = commandsOf(() => groups)
    const ctx = contextOf(commands, { lone: { cli: '/opt/bin/lone-cli' } })
    const items = await apolloClusters('', { env: 'cn-prd', cli: 'lone-cli', services: [] }, ctx, { appid: SERVICE })
    expect(values(items)).toEqual(['default', 'zone-1', 'zone-2', 'v61890', 'v78266'])
    // The label names the group in Chinese where the platform has one, and is the value otherwise.
    expect(items.find(item => item.value === 'zone-1')!.label).toBe('zone-1 (泳道一)')
    expect(items.find(item => item.value === 'zone-2')!.label).toBe('zone-2 (泳道二-未开启多泳道逻辑)')
    expect(items.find(item => item.value === 'v61890')!.label).toBe('v61890 (k8s灰度计划)')
    expect(items.filter(item => item.value === 'default')).toEqual([{ value: 'default', label: 'default' }])
    // The row names the service: the group list is read for it in the draft's Lone environment.
    expect(runs).toEqual([{ program: 'lone-cli', args: ['group', 'list', '--appid', SERVICE, '-e', 'cn-prd', '-f', 'json'] }])
    // Typing filters both values and labels; the same remembered list answers every query.
    expect(values(await apolloClusters('v61', { env: 'cn-prd', cli: 'lone-cli', services: [] }, ctx, { appid: SERVICE }))).toEqual(['v61890'])
    expect(values(await apolloClusters('灰度', { env: 'cn-prd', cli: 'lone-cli', services: [] }, ctx, { appid: SERVICE })))
      .toEqual(['v61890', 'v78266'])
    expect(runs).toHaveLength(1)
  })

  it('falls back to the usual clusters when the group list fails, and suggests only the default when it names no group', async () => {
    // Without a row service there is no group list to read at all.
    expect(await apolloClusters('', { env: 'cn-prd' }, contextOf(commandsOf(() => { throw new Error('no read') }).commands)))
      .toEqual(plain(['default', 'zone-1', 'zone-2']))
    const failing = commandsOf(() => new Error('lone-cli: command not found'))
    const failed = contextOf(failing.commands)
    expect(await apolloClusters('', { env: 'cn-prd' }, failed, { appid: 'svc-failing' })).toEqual(plain(['default', 'zone-1', 'zone-2']))
    // The fallback is filtered by the typed text too.
    expect(values(await apolloClusters('zone', { env: 'cn-prd' }, failed, { appid: 'svc-failing' }))).toEqual(['zone-1', 'zone-2'])
    // A group list that says nothing adds nothing beside the default.
    const empty = commandsOf(() => ({ data: { group_list: [] } }))
    expect(await apolloClusters('', { env: 'cn-prd' }, contextOf(empty.commands), { appid: 'svc-empty' })).toEqual(plain(['default']))
  })

  it('appends the clusters pasted into the settings after the group list, dropping duplicates', async () => {
    const { commands } = commandsOf(() => groups)
    const ctx = contextOf(commands)
    const config = { env: 'cn-prd', cli: 'lone-cli', services: [],
      // New lines, Chinese commas, enumeration commas and spaces all separate names.
      clusterPresets: 'zone-1\n v90000，v90001、v90002 v90003' }
    expect(values(await apolloClusters('', config, ctx, { appid: SERVICE })))
      .toEqual(['default', 'zone-1', 'zone-2', 'v61890', 'v78266', 'v90000', 'v90001', 'v90002', 'v90003'])
    expect(values(await apolloClusters('v9', config, ctx, { appid: SERVICE }))).toEqual(['v90000', 'v90001', 'v90002', 'v90003'])
    // Pasted clusters still show without a service, after the fallback names.
    expect(values(await apolloClusters('', { env: 'cn-prd', clusterPresets: 'v90000' },
      contextOf(commandsOf(() => { throw new Error('no read') }).commands))))
      .toEqual(['default', 'zone-1', 'zone-2', 'v90000'])
  })

  it('reuses a group list for the same service and environment, and reads another service again', async () => {
    const { commands, runs } = commandsOf(() => groups)
    const ctx = contextOf(commands)
    await apolloClusters('', { env: 'cn-prd' }, ctx, { appid: SERVICE })
    await apolloClusters('', { env: 'cn-prd' }, ctx, { appid: SERVICE })
    expect(runs).toHaveLength(1)
    await apolloClusters('', { env: 'cn-prd' }, ctx, { appid: 'bfe-pricing-calc-svc' })
    expect(runs).toHaveLength(2)
  })
})

describe('the Apollo namespaces', () => {
  const defaults = ['application', 'application_common', 'soa-timeout', 'od-route-itg', 'jdbc_group_dal']
  it('offers the common names plus the pasted ones, the configured namespaces and this row\'s draft, filtered by text', async () => {
    const ctx = contextOf(commandsOf(() => []).commands)
    const config = { raw: '', namespacePresets: 'jdbc_group_dal\nmy-pasted-ns，my-other-ns', apollo: [
      { appid: SERVICE, cluster: 'default', namespace: 'application' },
      { appid: SERVICE, cluster: 'zone-1', namespace: 'pricing-ns' },
      { appid: SERVICE, cluster: 'zone-2', namespace: 'pricing-ns' },
    ] }
    expect(await apolloNamespaces('', config, ctx, { namespace: 'typed-ns' }))
      .toEqual(plain([...defaults, 'my-pasted-ns', 'my-other-ns', 'pricing-ns', 'typed-ns']))
    expect(values(await apolloNamespaces('pricing', config, ctx))).toEqual(['pricing-ns'])
    expect(values(await apolloNamespaces('pasted', config, ctx, { namespace: 'my-pasted-ns' }))).toEqual(['my-pasted-ns'])
    expect(values(await apolloNamespaces('typed', config, ctx, { namespace: 'typed-ns' }))).toEqual(['typed-ns'])
    expect(await apolloNamespaces('', { apollo: 'not rows', namespacePresets: 7 }, ctx)).toEqual(plain(defaults))
    // A pasted list alone still adds its names, split by new lines, Chinese commas, enumeration commas and spaces.
    expect(values(await apolloNamespaces('', { namespacePresets: 'a-ns\nb-ns，c-ns、d-ns e-ns' }, ctx)))
      .toEqual([...defaults, 'a-ns', 'b-ns', 'c-ns', 'd-ns', 'e-ns'])
  })
})

describe('the Source kinds', () => {
  const field = (kind: { fields: readonly FieldSpec[] }, key: string): FieldSpec => {
    const found = kind.fields.find(item => item.key === key)
    if (!found) throw new Error(`No field ${key}`)
    return found
  }
  const columns = (kind: { fields: readonly FieldSpec[] }, key: string) => {
    const spec = field(kind, key)
    if (spec.type !== 'rows') throw new Error(`${key} is not a rows field`)
    return spec.columns
  }
  it('suggests the GitLab projects on the project field and the Lone environment from the static list', () => {
    expect(field(gitlabKind, 'project')).toMatchObject({ type: 'combo', choices: 'gitlab-projects', pattern: expect.any(String) })
    expect(gitlabKind.choices?.['gitlab-projects']).toBe(gitlabProjects)
    expect(field(loneKind, 'env')).toMatchObject({ type: 'combo', choices: 'lone-envs' })
    expect(loneKind.choices?.['lone-envs']).toBe(loneEnvs)
  })
  it('offers appids on the Lone service row and appids, clusters and namespaces on the Apollo row', () => {
    expect(columns(loneKind, 'services')[0]).toMatchObject({ key: 'appid', type: 'combo', choices: 'appids' })
    expect(loneKind.choices?.appids).toBe(appids)
    const apollo = columns(loneKind, 'apollo')
    expect(apollo.map(column => column.key)).toEqual(['appid', 'cluster', 'namespace'])
    expect(apollo.map(column => column.type === 'combo' ? column.choices : '')).toEqual(['appids', 'apollo-clusters', 'apollo-namespaces'])
    expect(loneKind.choices?.['apollo-clusters']).toBe(apolloClusters)
    expect(loneKind.choices?.['apollo-namespaces']).toBe(apolloNamespaces)
  })
  it('offers the Monitor environment and appids on the Monitor fields', () => {
    expect(field(monitorKind, 'env')).toMatchObject({ type: 'combo', choices: 'monitor-envs' })
    expect(monitorKind.choices?.['monitor-envs']).toBe(monitorEnvs)
    expect(columns(monitorKind, 'appids')[0]).toMatchObject({ key: 'appid', type: 'combo', choices: 'appids' })
    expect(monitorKind.choices?.appids).toBe(appids)
  })
  it('names a provider for every combo field and row column of these kinds', () => {
    for (const kind of [gitlabKind, loneKind, monitorKind] as SourceKind[]) {
      for (const spec of kind.fields) {
        if (spec.type === 'combo') expect(kind.choices?.[spec.choices], `${kind.kind}.${spec.key}`).toBeTypeOf('function')
        if (spec.type === 'rows') {
          for (const column of spec.columns) {
            if (column.type === 'combo') expect(kind.choices?.[column.choices], `${kind.kind}.${spec.key}.${column.key}`).toBeTypeOf('function')
          }
        }
      }
    }
  })
  it('bounds a CLI read with its own short timeout rather than the transport\'s long one', async () => {
    let signal: AbortSignal | undefined
    const commands = {
      run: async () => JSON.stringify([]),
      withSignal: (next: AbortSignal) => { signal = next; return commands },
    } as unknown as Commands
    await gitlabProjects('timeout', {}, contextOf(commands))
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal!.aborted).toBe(false)
  })
})
