/**
 * The suggestions of the Source settings' searchable dropdowns: the CLI reads of GitLab projects and Lone services,
 * the static platform and Apollo names, and the fields the Source kinds wire to them.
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

beforeEach(() => { clearChoicesCache() })

describe('static suggestions', () => {
  it('offers the Lone environments, the Monitor ones, and Apollo\'s usual clusters and namespaces without a CLI', async () => {
    expect(await loneEnvs()).toEqual(LONE_ENVS.map(value => ({ value, label: value })))
    expect(await monitorEnvs()).toEqual(['cn-stg', 'cn-pre', 'cn-prd'].map(value => ({ value, label: value })))
    expect(await apolloClusters()).toEqual(['default', 'zone-1', 'zone-2'].map(value => ({ value, label: value })))
    expect(await apolloNamespaces()).toEqual([{ value: 'application', label: 'application' }])
  })
})

describe('the GitLab projects', () => {
  it('reads the projects of the agent\'s account through glab api, one option per path', async () => {
    const { commands, runs } = commandsOf(() => [
      { id: 1, path_with_namespace: 'group-biz-platform/bfe-pricing-ai-svc' },
      // The instance may list a project twice; the dropdown takes it once.
      { id: 2, path_with_namespace: 'group-biz-platform/bfe-pricing-ai-svc' },
      { id: 3, name: 'No path at all' },
    ])
    const items = await gitlabProjects('pricing', { cli: '/opt/bin/glab-agent' }, contextOf(commands, {}, testGitlabDeployment()))
    expect(items).toEqual([{ value: 'group-biz-platform/bfe-pricing-ai-svc', label: 'group-biz-platform/bfe-pricing-ai-svc' }])
    expect(runs).toEqual([{ program: '/opt/bin/glab-agent',
      args: ['api', 'projects?membership=true&search=pricing&per_page=20&order_by=last_activity_at'] }])
  })

  it('falls back to the deployment\'s GitLab CLI, then to glab, and suggests nothing when the instance refuses the read', async () => {
    const deployed = commandsOf(() => [])
    await gitlabProjects('first', {}, contextOf(deployed.commands, {}, testGitlabDeployment()))
    expect(deployed.runs[0]!.program).toBe('/bin/false')
    const plain = commandsOf(() => [])
    await gitlabProjects('second', {}, contextOf(plain.commands))
    expect(plain.runs[0]!.program).toBe('glab')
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
