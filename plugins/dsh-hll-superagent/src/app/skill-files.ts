/** Loads packaged built-in skill definitions and prompt templates from disk. */
import { readFileSync } from 'node:fs'
import { packagePath } from '../infra/paths.ts'
/**
 * Reads a packaged text file with normalized Unix line endings.
 * @throws Naming the file when it is missing or whitespace-only, because `dsh-hll-superagent` cannot load without it.
 */
function packaged(...parts: string[]): { path: string; text: string } {
  const path = packagePath(...parts)
  let text: string
  try { text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n') }
  catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error(`Missing packaged file: ${path}`, { cause: error }) : error
  }
  if (!text.trim()) throw new Error(`Empty packaged file: ${path}`)
  return { path, text }
}
function load(name: string) {
  const { path, text } = packaged('skills', `dsh-hll-superagent-${name}`, 'SKILL.md')
  const [head, ...rest] = text.split('\n\n')
  const fields = (head ?? '').split('\n')
  const field = (key: string) => fields.find(line => line.startsWith(`${key}: `))?.slice(key.length + 2).trim()
  const skill = fields[0] === '---' ? field('name') : undefined
  const description = field('description')
  if (!skill || !description || !rest.length) throw new Error(`Invalid packaged skill: ${path}`)
  return { name: skill, description, content: rest.join('\n\n'), path }
}
export const bundledSkills = { feishu: load('feishu'), github: load('github'), gitlab: load('gitlab'), lone: load('lone'), monitor: load('monitor'),
  pmis: load('pmis') }
/** True when `name` is a skill packaged with dsh-hll-superagent, the ones of the Sources. */
export const isBundledSkill = (name: string): name is keyof typeof bundledSkills => Object.hasOwn(bundledSkills, name)
/**
 * Loads a built-in prompt file (`prompts/<name>.md`). Source `.md` files are written one sentence per line for
 * readable diffs; `promptFile` joins lines within each paragraph with spaces while keeping blank-line paragraph breaks.
 */
export function promptFile(name: string): string {
  const paragraphs = packaged('prompts', `${name}.md`).text.trim().split(/\n(?:[ \t]*\n)+/)
  return paragraphs.map(paragraph => paragraph.split('\n').map(line => line.trim()).join(' ')).join('\n')
}
