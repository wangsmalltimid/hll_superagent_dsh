/** A PMIS story that moved to another status, as a senderless Trigger. */
import { key, type Trigger } from '../../../core/index.ts'
import { storyUrl } from './kind.ts'
import type { Person, Story } from './read.ts'

/** How one person is named in a Trigger: their Chinese name, their login, or nothing when the story names none. */
const person = (value: Person | null | undefined): string => value?.userName?.trim() || value?.englishName?.trim() || ''
/** What a status is called, falling back to the node id when PMIS answers the id alone. */
const statusOf = (id: string, name: string | null | undefined): string => name?.trim() || id

/** One story that moved from `before` to the status it is in now, on the Thread of that story. */
export function statusTrigger(source: string, env: string, story: Story, before: { status: string; statusName: string }): Trigger {
  const id = String(story.id)
  const projectId = story.projectId === null || story.projectId === undefined ? '' : String(story.projectId)
  const now = String(story.status ?? '')
  const from = statusOf(before.status, before.statusName), to = statusOf(now, story.statusName)
  const dates = [
    story.devFinishDate ? `开发完成：${story.devFinishDate}` : '',
    story.debugFinishDate ? `联调完成：${story.debugFinishDate}` : '',
    story.planReleaseScheduleDate ? `预计发布：${story.planReleaseScheduleDate}` : '',
    story.actualReleaseTime ? `实际发布：${story.actualReleaseTime}` : '',
  ].filter(Boolean)
  const people = [
    person(story.devOwner) ? `开发：${person(story.devOwner)}` : '',
    person(story.qaOwner) ? `测试：${person(story.qaOwner)}` : '',
    person(story.assignedPm) ? `产品：${person(story.assignedPm)}` : '',
  ].filter(Boolean)
  const at = new Date().toISOString()
  const lines = [
    `PMIS 需求流转：《${story.storyName?.trim() || id}》`,
    `状态：${from} → ${to}`,
    `需求：${id}${story.projectName ? ` · ${story.projectName}` : ''}${story.storyTypeName ? ` · ${story.storyTypeName}` : ''}`,
    story.relationSystemName ? `涉及系统：${story.relationSystemName}` : '',
    people.join('；'),
    ...dates,
    projectId ? `链接：${storyUrl(env, projectId, id)}` : '',
    `时间：${at}`,
  ].filter(Boolean)
  return {
    id: key('pmis-status', source, id, before.status, now), source, threads: [{ source, id: `story:${id}` }],
    actor: { source, id: '' }, human: false, at, text: lines.join('\n'),
    meta: { row: 'status', storyId: id, status: now, statusName: statusOf(now, story.statusName), fromStatus: before.status,
      fromStatusName: statusOf(before.status, before.statusName), projectId, system: story.relationSystemName ?? '' },
  }
}
