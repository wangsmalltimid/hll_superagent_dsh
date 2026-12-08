/** The Monitor polling round: the alarms of each configured service in a recent window, each against its own baseline. */
import type { Commands } from '../../../infra/commands.ts'
import { KV } from '../../../kv.ts'
import type { SourceContext } from '../../host.ts'
import type { MonitorConfig } from './kind.ts'
import { listAlarms } from './read.ts'
import { newRound, type PlatformRound } from '../round.ts'
import { alarmTrigger, FIRING, RECOVERED, recoveryTrigger } from './trigger.ts'

/** How many alarms one read asks for; the platform refuses a larger page, and a window that holds more is cut to the newest. */
const LIMIT = 50
/** The shortest window one read covers, so a slow poll still overlaps the previous one. */
const WINDOW_MS = 300_000
/** How many alarms one scope remembers, so an alarm that leaves the window is still known when it comes back. */
const MAX_KNOWN = 500

/**
 * Reads the alarms of every configured service once. Each service fails on its own, so a service the account cannot read
 * does not keep the others from being read, and a read that has no record yet only writes the baseline: the alarms already
 * firing when the Source was switched on are not received.
 */
export async function pollMonitor(ctx: SourceContext, instance: string, config: MonitorConfig, signal?: AbortSignal): Promise<PlatformRound> {
  const commands = ctx.commands.withSignal(signal)
  const round = newRound()
  const stopped = () => !!signal?.aborted || !ctx.config<MonitorConfig>(instance)
  const scopes = config.appids.length ? config.appids.map(row => row.appid) : ['']
  for (const appid of scopes) {
    if (stopped()) break
    try { await pollScope(ctx, commands, instance, config, appid, round) }
    catch (error) { if (!stopped()) round.failures.push(`alarms ${appid || 'all'}: ${String(error)}`) }
  }
  return round
}

/** Emits a Trigger for each alarm that appeared, recovered or fired again since the last read of one scope. */
async function pollScope(ctx: SourceContext, commands: Commands, instance: string, config: MonitorConfig, appid: string,
  round: PlatformRound): Promise<void> {
  const key = KV.monitor.alarms(instance, appid || '*')
  const known = ctx.state.get(key)?.statuses
  const end = Date.now()
  const page = await listAlarms(commands, config.cli, config.env,
    { start: end - Math.max(config.pollSeconds * 3000, WINDOW_MS), end, pageSize: LIMIT,
      ...appid ? { appid } : {}, ...config.severity ? { severity: config.severity } : {} }, round.tally)
  // The window matches an alarm's last update, so a long-standing alarm that recovered is in it; a burst wider than one page is
  // not, and saying so keeps the Source from reading as complete while alarms were left unread.
  if (page.total > page.alarms.length) {
    round.failures.push(`alarms ${appid || 'all'}: read ${page.alarms.length} of ${page.total} in the window; narrow the services or the severity`)
  }
  // What the last read knew stays known: an alarm that left the window while firing is not a new alarm when it comes back.
  const statuses: Record<string, string> = { ...known }
  // Oldest first, so the events enter the Engine in the order the platform produced them.
  for (const alarm of [...page.alarms].sort((a, b) => (a.started_at ?? a.created_at ?? 0) - (b.started_at ?? b.created_at ?? 0))) {
    const id = String(alarm.id)
    const status = alarm.status ?? ''
    if (!status) continue
    statuses[id] = status
    // The first read only writes the baseline: the alarms already firing when the Source was switched on are not received.
    if (!known) continue
    const before = known[id]
    if (before === status) continue
    const firing = FIRING.has(status), wasFiring = before !== undefined && FIRING.has(before)
    if (firing && !wasFiring) {
      if (!config.watchAlarms) continue
      await ctx.receive(alarmTrigger(instance, alarm))
      round.received += 1
      ctx.threads.describe(`${instance}:alarm:${id}`, { label: `${alarm.appid ?? appid} ${alarm.rule_name ?? id}` })
    } else if (!firing && wasFiring && RECOVERED.has(status)) {
      if (!config.watchRecoveries) continue
      await ctx.receive(recoveryTrigger(instance, alarm))
      round.received += 1
    }
  }
  ctx.state.set(key, { statuses: Object.fromEntries(Object.entries(statuses).slice(-MAX_KNOWN)) })
}
