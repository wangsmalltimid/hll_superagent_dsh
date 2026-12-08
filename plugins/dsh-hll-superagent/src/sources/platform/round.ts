/** What one polling round of a platform Source did: the events it received, the reads that failed, and what it could not parse. */
import type { Tally } from '../../infra/commands.ts'

export interface PlatformRound { received: number; failures: string[]; tally: Tally }
export const newRound = (): PlatformRound => ({ received: 0, failures: [], tally: { skipped: 0 } })
/** The error a round raises once every target has been read, so that one failing target does not stop the others. */
export const roundError = (round: PlatformRound): Error | undefined =>
  round.failures.length ? new Error(`${round.failures.length} reads failed: ${round.failures.slice(0, 3).join('; ')}`) : undefined
