/** One polling loop per enabled instance of a platform Source kind, re-read from the settings on a timer. */
import type { Context } from '@deepseek-ai/cordis'
import type { SourceKind } from '../kind.ts'
import { health, type SourceContext } from '../host.ts'
import { pause } from '../poll.ts'
import { roundError, type PlatformRound } from './round.ts'

/** The tunables every platform kind's configuration carries. */
export interface PlatformTuning extends Record<string, unknown> { pollSeconds: number; failuresBeforeError: number }
/** What a platform kind needs to be polled: its kind, when a configuration has anything to read, and one round of reads. */
export interface PlatformWatch<C extends PlatformTuning> {
  kind: SourceKind<C>
  ready(config: C): boolean
  poll(ctx: SourceContext, instance: string, config: C, signal: AbortSignal): Promise<PlatformRound>
}

/** Health entry this kind reports through; its instance prefix is added by the registry. */
const entryOf = (kind: { kind: string; health: readonly string[] }): string => kind.health[0] ?? kind.kind

/** Enabled instances of one kind to poll; a kind whose schema cannot be read yet has none, and that must not fail the plugin. */
function instancesOf(ctx: Context, kind: string): string[] {
  try {
    return ctx.hllSuperagent.sources.instances().filter(instance => instance.kind === kind && instance.enabled).map(instance => instance.id)
  } catch {
    return []
  }
}

/** The Source context of one instance, so its health entries are keyed by the instance id. */
function contextOf(ctx: Context, kind: { kind: string; health: readonly string[] }, instance: string): SourceContext {
  return ctx.hllSuperagent.context({ kind: kind.kind, id: instance, health: kind.health } as unknown as { kind: string; health: readonly string[] })
}

/** How a loop ended: it was aborted (so it may start again), or it cannot work in this process at all. */
type WatchOutcome = 'aborted' | 'fatal'

/**
 * Polls one instance: quiet while it is off or has nothing configured, and a round that keeps failing becomes that
 * instance's error health once it has failed `failuresBeforeError` times in a row.
 *
 * Returns `fatal` when the runtime itself never became ready. That promise settles once and stays rejected, so a loop that
 * ended there would fail identically on every retry; the supervisor keeps such an instance out of the rotation instead of
 * restarting it every reconcile tick, and reports the reason once.
 */
async function watch<C extends PlatformTuning>(source: SourceContext, watched: PlatformWatch<C>, instance: string,
  signal: AbortSignal): Promise<WatchOutcome> {
  const entry = entryOf(watched.kind)
  try {
    await source.ready
  } catch (error) {
    if (!signal.aborted) source.report(entry, { state: 'error', detail: String(error) })
    return 'fatal'
  }
  let failures = 0
  while (!signal.aborted) {
    const config = source.config<C>(instance)
    let seconds = config?.pollSeconds ?? 60
    if (!config || !watched.ready(config)) {
      failures = 0
      if (!signal.aborted) source.report(entry, health('paused', 'sourceOff'))
    } else {
      seconds = config.pollSeconds
      let round: PlatformRound
      try {
        round = await watched.poll(source, instance, config, signal)
      } catch (error) {
        if (signal.aborted) break
        round = { received: 0, failures: [String(error)], tally: { skipped: 0 } }
      }
      const error = roundError(round)
      failures = error ? failures + 1 : 0
      if (!signal.aborted) {
        if (error && failures >= config.failuresBeforeError) {
          source.report(entry, health('error', 'pollFailures', { count: String(failures), error: error.message }))
        } else {
          // A round that failed fewer times than the threshold is retried on the next poll; saying so keeps the Source from
          // reading as healthy while a read is in fact failing.
          source.report(entry, { state: 'ready', at: new Date().toISOString(),
            detail: `${round.received} events; ${error ? `${failures} failed round(s), retried; ` : ''}next poll ≥ ${seconds}s` })
        }
      }
    }
    await pause(seconds * 1000, signal)
  }
  // Only an abort ends the loop, and that is not a failure: the supervisor may start the instance again.
  return 'aborted'
}

/** One running polling loop: the abort that stops it, and the loop's own end. */
interface Loop { stop: () => void; done: Promise<void> }
/**
 * How long the polling effect waits between two reads of the settings, for instances that were enabled, added or removed
 * while the plugin stayed loaded. It is not a poll interval: each loop keeps its own `pollSeconds`.
 */
const RECONCILE_MS = 5000

/**
 * Starts one loop per enabled instance and stops the loops whose instance went away, re-reading the settings on a timer
 * rather than once when the plugin loads.
 *
 * `Settings.save` restarts the plugin only when a save changes a field setup reads. A Source enabled, configured or added
 * afterwards therefore keeps the plugin — and this effect — loaded, so a set read only at load would leave that Source
 * without a loop for the rest of the plugin's life. Re-reading the set costs one settings parse per interval, and a loop
 * that is already running is left alone.
 *
 * A loop that ended `fatal` (the runtime never became ready) is not restarted: `source.ready` is settled for the life of
 * the process, so every retry would fail the same way and overwrite the health detail with the same message on every tick.
 * Such an instance is recorded in `dead` and left alone; it leaves that set when it is switched off and back on, so an
 * operator who fixed the runtime by editing settings does get a fresh attempt.
 */
export function supervise<C extends PlatformTuning>(ctx: Context, watched: PlatformWatch<C>, intervalMs = RECONCILE_MS): () => Promise<void> {
  const loops = new Map<string, Loop>()
  /** Instances whose loop cannot run in this process; cleared when the instance is disabled. */
  const dead = new Set<string>()
  const start = (instance: string): void => {
    const controller = new AbortController()
    const source = contextOf(ctx, watched.kind, instance)
    // A failure escaping the loop would terminate DSH, so it is reported as source health instead.
    const done = watch(source, watched, instance, controller.signal)
      .catch((error: unknown): WatchOutcome => {
        source.report(entryOf(watched.kind), { state: 'error', detail: String(error) })
        return 'fatal'
      })
      .then((outcome: WatchOutcome) => {
        loops.delete(instance)
        if (outcome === 'fatal') dead.add(instance)
      })
    loops.set(instance, { stop: () => controller.abort(), done })
  }
  const reconcile = (): void => {
    const wanted = new Set(instancesOf(ctx, watched.kind.kind))
    // An instance that is no longer wanted is stopped and forgotten, so re-enabling it starts a fresh loop.
    for (const instance of [...dead]) if (!wanted.has(instance)) dead.delete(instance)
    for (const [instance, loop] of loops) if (!wanted.has(instance)) { loop.stop(); loops.delete(instance) }
    for (const instance of wanted) if (!loops.has(instance) && !dead.has(instance)) start(instance)
  }
  reconcile()
  const timer = setInterval(reconcile, intervalMs)
  return async () => {
    clearInterval(timer)
    const running = [...loops.values()]
    loops.clear()
    for (const loop of running) loop.stop()
    await Promise.all(running.map(loop => loop.done))
  }
}
