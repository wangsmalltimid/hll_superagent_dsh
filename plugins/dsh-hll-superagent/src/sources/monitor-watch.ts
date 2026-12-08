/** Monitor alarm source plugin entry: registers the kind and keeps one polling loop per enabled instance. */
import type { Context } from '@deepseek-ai/cordis'
import { monitorKind, monitorReady, type MonitorConfig } from './platform/monitor/kind.ts'
import { pollMonitor } from './platform/monitor/poll.ts'
import { supervise, type PlatformWatch } from './platform/supervise.ts'

export const kind = monitorKind
export const name = 'dsh-hll-superagent-monitor'
export const inject = ['hllSuperagent']

const watched: PlatformWatch<MonitorConfig> = { kind: monitorKind, ready: monitorReady, poll: pollMonitor }

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.hllSuperagent.sources.register(monitorKind), 'monitor: source kind')
  ctx.effect(() => supervise(ctx, watched), 'monitor: platform polling')
}
