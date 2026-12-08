/** PMIS story source plugin entry: registers the kind and keeps one polling loop per enabled instance. */
import type { Context } from '@deepseek-ai/cordis'
import { pmisKind, pmisReady, type PmisConfig } from './platform/pmis/kind.ts'
import { pollPmis } from './platform/pmis/poll.ts'
import { supervise, type PlatformWatch } from './platform/supervise.ts'

export const kind = pmisKind
export const name = 'dsh-hll-superagent-pmis'
export const inject = ['hllSuperagent']

const watched: PlatformWatch<PmisConfig> = { kind: pmisKind, ready: pmisReady, poll: pollPmis }

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.hllSuperagent.sources.register(pmisKind), 'pmis: source kind')
  ctx.effect(() => supervise(ctx, watched), 'pmis: platform polling')
}
