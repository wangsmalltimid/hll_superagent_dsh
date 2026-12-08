/** Lone platform source plugin entry: registers the kind and keeps one polling loop per enabled instance. */
import type { Context } from '@deepseek-ai/cordis'
import { loneKind, loneReady, type LoneConfig } from './platform/lone/kind.ts'
import { pollLone } from './platform/lone/poll.ts'
import { supervise, type PlatformWatch } from './platform/supervise.ts'

export const kind = loneKind
export const name = 'dsh-hll-superagent-lone'
export const inject = ['hllSuperagent']

const watched: PlatformWatch<LoneConfig> = { kind: loneKind, ready: loneReady, poll: pollLone }

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.hllSuperagent.sources.register(loneKind), 'lone: source kind')
  ctx.effect(() => supervise(ctx, watched), 'lone: platform polling')
}
