/** Runs a company platform CLI (`lone-cli`, `monitor-cli`) and parses the JSON it prints on stdout. */
import type { Commands } from '../../infra/commands.ts'

/**
 * Runs `program` with `args` and parses its stdout as JSON. Both CLIs print their result as JSON on stdout and every
 * diagnostic on stderr, so output that does not parse means the CLI printed something else; the arguments stay out of the
 * error, as they name services.
 */
export async function runJson<T>(commands: Commands, program: string, args: readonly string[]): Promise<T> {
  const output = await commands.run(program, [...args])
  try { return JSON.parse(output) as T }
  catch { throw new Error(`${program} printed no JSON`) }
}
