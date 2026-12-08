/** Lone platform reads through `lone-cli`: release records, the values of an Apollo namespace, and build artifacts. */
import { z } from 'zod'
import { validItems, type Commands, type Tally } from '../../../infra/commands.ts'
import { runJson } from '../cli.ts'

/**
 * One release record of `lone-cli release list`. `status` is 0 未发布, 1 成功, 2 失败, 3 进行中; a non-empty `hll_zone`
 * marks a swim-lane release, and `hll_group` the group it belongs to.
 */
export const ReleaseSchema = z.looseObject({
  id: z.string(), status: z.string(), service: z.string().nullish(), rel_type: z.union([z.string(), z.number()]).nullish(),
  hll_group: z.string().nullish(), hll_zone: z.string().nullish(), build_branch: z.string().nullish(), build_id: z.string().nullish(),
  build_version: z.string().nullish(), release_version: z.string().nullish(), task_name: z.string().nullish(),
  user_name: z.string().nullish(), created_at: z.string().nullish(), updated_at: z.string().nullish(), extra: z.string().nullish(),
})
export type Release = z.infer<typeof ReleaseSchema>
/** One configuration item of `lone-cli apollo namespace`. */
export const ApolloItemSchema = z.looseObject({ key: z.string(), value: z.string().nullish(), isDeleted: z.boolean().nullish() })
/** One build artifact of `lone-cli ci artifacts`. */
export const ArtifactSchema = z.looseObject({
  artifact_id: z.number(), artifact_created_at: z.string().nullish(), build_branch: z.string().nullish(),
  build_created_by: z.string().nullish(), build_version: z.string().nullish(), image_repo: z.string().nullish(), name: z.string().nullish(),
  pipeline_name: z.string().nullish(), pipeline_run_id: z.number().nullish(), short_name: z.string().nullish(), size: z.string().nullish(),
})
export type Artifact = z.infer<typeof ArtifactSchema>

/** One service whose releases are read; `relType` is 1 for ECS and 2 for K8S. */
export interface ReleaseTarget { appid: string; relType: string }
/** One Apollo namespace of a service, in one cluster. */
export interface ApolloTarget { appid: string; namespace: string; cluster: string }

/** The `{ ok, data }` envelope every `lone-cli` read prints; a read that reports a failure has no usable `data`. */
function data<T>(schema: z.ZodType<T>, output: unknown): T {
  const parsed = z.looseObject({ ok: z.boolean().nullish(), data: schema }).parse(output)
  if (parsed.ok === false) throw new Error('lone-cli reported a failure')
  return parsed.data
}

/** The newest `limit` release records of one service, newest first. */
export async function listReleases(commands: Commands, cli: string, env: string, target: ReleaseTarget, limit: number, tally?: Tally): Promise<Release[]> {
  // A service with no record at all answers with `data: null` rather than an empty list.
  const listed = data(z.array(z.unknown()).nullish(), await runJson(commands, cli,
    ['-e', env, 'release', 'list', '--appid', target.appid, '--rel-type', target.relType, '--limit', String(limit)]))
  return validItems(ReleaseSchema, listed ?? [], tally)
}
/** The live values of one Apollo namespace by key; items the namespace marks deleted are left out. */
export async function readNamespace(commands: Commands, cli: string, env: string, target: ApolloTarget, tally?: Tally): Promise<Record<string, string>> {
  const items = validItems(ApolloItemSchema, data(z.array(z.unknown()).nullish(), await runJson(commands, cli,
    ['-e', env, 'apollo', 'namespace', '--appid', target.appid, '--namespaceName', target.namespace, '--cluster-name', target.cluster])) ?? [], tally)
  const values: Record<string, string> = {}
  for (const item of items) if (item.isDeleted !== true) values[item.key] = item.value ?? ''
  return values
}
/** The newest `limit` build artifacts of one service, newest first. */
export async function listArtifacts(commands: Commands, cli: string, env: string, appid: string, limit: number, tally?: Tally): Promise<Artifact[]> {
  const listed = data(z.looseObject({ list: z.array(z.unknown()).nullish() }), await runJson(commands, cli,
    ['-e', env, 'ci', 'artifacts', '--appid', appid, '--num-per-page', String(limit)]))
  return validItems(ArtifactSchema, listed.list ?? [], tally).slice(0, limit)
}
