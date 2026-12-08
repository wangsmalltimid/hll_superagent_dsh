/** Monitor alarms as senderless Triggers: an alarm that started firing, and an alarm that recovered. */
import { key, type Trigger } from '../../../core/index.ts'
import type { Alarm } from './read.ts'

/** The statuses an alarm is still firing in, and the ones it has left. */
export const FIRING = new Set(['firing', 'active', 'acked'])
export const RECOVERED = new Set(['recovered', 'resolved'])

const time = (ms: number | null | undefined): string => typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : ''
const people = (alarm: Alarm): string => (alarm.owner?.length ? alarm.owner : alarm.contact_users ?? [])
  .filter((person): person is string => typeof person === 'string').join('、')

/**
 * One alarm on the Thread of that alarm. The ID carries the status and the alarm's own update time, so an alarm that fires,
 * recovers and fires again produces a distinct Trigger each time instead of being deduplicated as the same event.
 */
function alarm(source: string, item: Alarm, row: 'alarm' | 'recovery', at: string): Trigger {
  const severity = (item.severity ?? '').toUpperCase()
  const title = `${row === 'alarm' ? 'Monitor 告警触发' : 'Monitor 告警恢复'}：${item.rule_name ?? ''}${severity ? `（${severity}）` : ''}`
  const started = time(item.started_at ?? item.created_at)
  const lines = [
    title,
    item.appid ? `服务：${item.appid}` : '',
    item.content ? `内容：${item.content}` : '',
    item.instance_name || item.instance ? `实例：${item.instance_name ?? item.instance}` : '',
    row === 'alarm' && item.value !== null && item.value !== undefined ? `当前值：${item.value}` : '',
    item.team ? `团队：${item.team}` : '',
    item.path ? `路径：${item.path}` : '',
    people(item) ? `负责人：${people(item)}` : '',
    started ? `开始时间：${started}` : '',
    `时间：${at}`,
  ].filter(Boolean)
  return {
    id: key('monitor-alarm', source, String(item.id), row, item.status ?? '', String(item.updated_at ?? item.started_at ?? '')),
    source, threads: [{ source, id: `alarm:${item.id}` }],
    actor: { source, id: '' }, human: false, at, text: lines.join('\n'),
    meta: { row, alarmId: item.id, appid: item.appid ?? '', ruleId: item.rule_id ?? '', ruleName: item.rule_name ?? '',
      severity: item.severity ?? '', status: item.status ?? '', instance: item.instance_name ?? item.instance ?? '',
      value: String(item.value ?? '') },
  }
}

/** An alarm that started firing. */
export const alarmTrigger = (source: string, item: Alarm, at = new Date().toISOString()): Trigger => alarm(source, item, 'alarm', at)
/** An alarm that recovered after it was seen firing. */
export const recoveryTrigger = (source: string, item: Alarm, at = new Date().toISOString()): Trigger => alarm(source, item, 'recovery', at)
