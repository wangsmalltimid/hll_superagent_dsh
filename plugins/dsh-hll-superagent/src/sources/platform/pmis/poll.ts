/** The PMIS polling round: the status each watched story is in, against its own baseline. */
import type { Commands } from '../../../infra/commands.ts'
import { KV } from '../../../kv.ts'
import type { SourceContext } from '../../host.ts'
import { pmisStories, pmisWatchers, type PmisConfig } from './kind.ts'
import { pmisMcpAuth } from './credentials.ts'
import { PmisMcp, type PmisTransport } from './mcp.ts'
import { readStory, type Story } from './read.ts'
import { newRound, type PlatformRound } from '../round.ts'
import { statusTrigger } from './trigger.ts'

/**
 * Reads every watched story once: the ones the settings list, and the ones the people watched over MCP take part in. Each
 * read fails on its own, so one story that cannot be read does not keep the others from being read, and a story that has no
 * record yet only writes the baseline: the status it was in before the Source was switched on is not received.
 */
export async function pollPmis(ctx: SourceContext, instance: string, config: PmisConfig, signal?: AbortSignal,
  transport?: PmisTransport): Promise<PlatformRound> {
  const commands = ctx.commands.withSignal(signal)
  const round = newRound()
  const stopped = () => !!signal?.aborted || !ctx.config<PmisConfig>(instance)
  const read = async (name: string, work: () => Promise<void>): Promise<void> => {
    if (stopped()) return
    try { await work() }
    catch (error) { if (!stopped()) round.failures.push(`${name}: ${String(error)}`) }
  }
  if (config.watchStatus) {
    for (const storyId of pmisStories(config)) {
      await read(`story ${storyId}`, () => pollStatus(ctx, commands, instance, config, storyId, round))
    }
  }
  const watchers = pmisWatchers(config)
  if (config.watchStatus && watchers.length > 0) {
    await read(`stories of ${watchers.join(', ')}`, async () => {
      const session = transport ?? await sessionOf(config)
      const stories = await session.query(signal)
      for (const story of stories) {
        if (stopped()) return
        await record(ctx, instance, config.env, story, round)
      }
    })
  }
  return round
}

/** One MCP session, with the address and token the settings name and otherwise the machine's own `pmis-mcp`. */
async function sessionOf(config: PmisConfig): Promise<PmisMcp> {
  const auth = await pmisMcpAuth(config)
  if (!auth) throw new Error('no PMIS MCP address or token: neither the settings nor this machine names a pmis-mcp server')
  return new PmisMcp({ url: auth.url, token: auth.token, people: pmisWatchers(config) })
}

/** Reads one listed story, whose id a person wrote in the settings. */
async function pollStatus(ctx: SourceContext, commands: Commands, instance: string, config: PmisConfig, storyId: string,
  round: PlatformRound): Promise<void> {
  await record(ctx, instance, config.env, await readStory(commands, config.cli, config.env, storyId), round)
}

/** Records the status one story is in now, and receives a Trigger when it moved since the last read. */
async function record(ctx: SourceContext, instance: string, env: string, story: Story, round: PlatformRound): Promise<void> {
  const storyId = String(story.id)
  const key = KV.pmis.status(instance, storyId)
  const known = ctx.state.get(key)
  const status = String(story.status ?? '')
  if (known && known.status !== status) {
    await ctx.receive(statusTrigger(instance, env, story, known))
    round.received += 1
    ctx.threads.describe(`${instance}:story:${storyId}`, { label: `PMIS ${story.storyName?.trim() || storyId}` })
  }
  ctx.state.set(key, { status, statusName: story.statusName ?? '' })
}
