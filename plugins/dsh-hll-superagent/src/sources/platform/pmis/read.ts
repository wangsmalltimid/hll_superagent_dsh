/** PMIS reads through `pmis-cli`: what a story is, and the status it is in. */
import { z } from 'zod'
import type { Commands } from '../../../infra/commands.ts'
import { runJson } from '../cli.ts'

/** A person the story names: `UserSimpleVO` as PMIS answers it. */
const PersonSchema = z.looseObject({
  userId: z.union([z.string(), z.number()]).nullish(), userName: z.string().nullish(), englishName: z.string().nullish(),
})
export type Person = z.infer<typeof PersonSchema>

/**
 * One story as `selectStoryDetail` answers it. `status` is the node the story is in and `statusName` what that node is called;
 * the four dates are what the process plans, and only `actualReleaseTime` says what happened.
 */
export const StorySchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  projectId: z.union([z.string(), z.number()]).nullish(), projectName: z.string().nullish(),
  storyName: z.string().nullish(), storyTypeName: z.string().nullish(), relationSystemName: z.string().nullish(),
  status: z.union([z.string(), z.number()]).nullish(), statusName: z.string().nullish(),
  devOwner: PersonSchema.nullish(), qaOwner: PersonSchema.nullish(), assignedPm: PersonSchema.nullish(),
  ownerIds: z.array(PersonSchema).nullish(),
  planReleaseScheduleDate: z.string().nullish(), actualReleaseTime: z.string().nullish(),
  devFinishDate: z.string().nullish(), debugFinishDate: z.string().nullish(),
})
export type Story = z.infer<typeof StorySchema>

/** The `{ ok, data }` envelope every `pmis-cli` read prints; a read that reports a failure has no usable `data`. */
function data<T>(schema: z.ZodType<T>, output: unknown): T {
  const parsed = z.looseObject({ ok: z.boolean().nullish(), data: schema.nullish() }).parse(output)
  if (parsed.ok === false) throw new Error('pmis-cli reported a failure')
  // A story the account cannot read answers with no data at all, which is not a shape error.
  if (parsed.data === null || parsed.data === undefined) throw new Error('pmis-cli returned no story')
  return parsed.data
}

/** The detail endpoint of one story; the id travels as the `id` query parameter. */
const DETAIL = '/polaris-gateway/api/story/selectStoryDetail'

/** One story by id. */
export async function readStory(commands: Commands, cli: string, env: string, storyId: string): Promise<Story> {
  return data(StorySchema, await runJson(commands, cli, ['--env', env, 'api', 'GET', DETAIL, '--query', `id=${storyId}`]))
}
