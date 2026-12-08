/** The Lone polling round: releases, Apollo namespaces and build artifacts of the configured services, each against its own baseline. */
import type { Commands } from '../../../infra/commands.ts'
import { KV } from '../../../kv.ts'
import type { SourceContext } from '../../host.ts'
import type { LoneConfig } from './kind.ts'
import { listArtifacts, listReleases, readNamespace, type ApolloTarget, type ReleaseTarget } from './read.ts'
import { newRound, type PlatformRound } from '../round.ts'
import { apolloChanges, apolloTrigger, buildTrigger, releaseTrigger, SETTLED } from './trigger.ts'

/** How many records one read asks for; the newest ones are the ones that can have changed since the last round. */
const LIMIT = 20

/**
 * Reads every switched-on item once. Each target fails on its own, so a service the account cannot read does not keep the
 * others from being read, and a read that has no record yet only writes the baseline: what happened before the Source was
 * switched on is not received.
 */
export async function pollLone(ctx: SourceContext, instance: string, config: LoneConfig, signal?: AbortSignal): Promise<PlatformRound> {
  const commands = ctx.commands.withSignal(signal)
  const round = newRound()
  const stopped = () => !!signal?.aborted || !ctx.config<LoneConfig>(instance)
  const read = async (name: string, work: () => Promise<void>): Promise<void> => {
    if (stopped()) return
    try { await work() }
    catch (error) { if (!stopped()) round.failures.push(`${name}: ${String(error)}`) }
  }
  if (config.watchRelease) {
    for (const target of config.services) {
      await read(`release ${target.appid}`, () => pollReleases(ctx, commands, instance, config, target, round))
    }
  }
  if (config.watchBuild) {
    for (const appid of new Set(config.services.map(row => row.appid))) {
      await read(`build ${appid}`, () => pollBuilds(ctx, commands, instance, config, appid, round))
    }
  }
  if (config.watchApollo) {
    for (const target of config.apollo) {
      await read(`apollo ${target.appid}/${target.namespace}`, () => pollApollo(ctx, commands, instance, config, target, round))
    }
  }
  return round
}

/** Emits a Trigger for each release record that reached success or failure since the last read. */
async function pollReleases(ctx: SourceContext, commands: Commands, instance: string, config: LoneConfig, target: ReleaseTarget,
  round: PlatformRound): Promise<void> {
  const key = KV.lone.release(instance, `${target.appid}/${target.relType}`)
  const known = ctx.state.get(key)?.statuses
  const releases = await listReleases(commands, config.cli, config.env, target, LIMIT, round.tally)
  const statuses: Record<string, string> = {}
  // Oldest first, so the events enter the Engine in the order the platform produced them.
  for (const release of [...releases].reverse()) {
    statuses[release.id] = release.status
    if (!known || !SETTLED.has(release.status) || known[release.id] === release.status) continue
    await ctx.receive(releaseTrigger(instance, release, target.relType))
    round.received += 1
    ctx.threads.describe(`${instance}:release:${release.id}`, { label: `${release.service ?? target.appid} 发布 ${release.id}` })
  }
  ctx.state.set(key, { statuses })
}

/** Emits a Trigger for each build artifact that was not in the last read. */
async function pollBuilds(ctx: SourceContext, commands: Commands, instance: string, config: LoneConfig, appid: string,
  round: PlatformRound): Promise<void> {
  const key = KV.lone.build(instance, appid)
  const known = ctx.state.get(key)?.ids
  const artifacts = await listArtifacts(commands, config.cli, config.env, appid, LIMIT, round.tally)
  if (known) {
    for (const artifact of [...artifacts].reverse()) {
      const id = String(artifact.artifact_id)
      if (known.includes(id)) continue
      await ctx.receive(buildTrigger(instance, appid, artifact))
      round.received += 1
      ctx.threads.describe(`${instance}:build:${id}`, { label: `${appid} 构建 ${artifact.short_name ?? id}` })
    }
  }
  ctx.state.set(key, { ids: artifacts.map(artifact => String(artifact.artifact_id)) })
}

/** Emits one Trigger for the keys of one Apollo namespace whose value changed since the last read. */
async function pollApollo(ctx: SourceContext, commands: Commands, instance: string, config: LoneConfig, target: ApolloTarget,
  round: PlatformRound): Promise<void> {
  const key = KV.lone.apollo(instance, `${target.appid}/${target.namespace}/${target.cluster}`)
  const known = ctx.state.get(key)?.values
  const values = await readNamespace(commands, config.cli, config.env, target, round.tally)
  if (known) {
    const changes = apolloChanges(known, values)
    if (changes.length) {
      await ctx.receive(apolloTrigger(instance, target, changes))
      round.received += 1
      ctx.threads.describe(`${instance}:apollo:${target.appid}:${target.namespace}:${target.cluster}`,
        { label: `${target.appid} ${target.namespace}` })
    }
  }
  ctx.state.set(key, { values })
}
