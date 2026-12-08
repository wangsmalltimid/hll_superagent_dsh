/** Lone platform events as senderless Triggers: a release that succeeded or failed, an Apollo namespace that changed, and a new build artifact. */
import { isoTime, key, type Trigger } from '../../../core/index.ts'
import type { ApolloTarget, Artifact, Release } from './read.ts'

/** What a release record's `status` means, as `lone-cli` reports it. */
export const RELEASE_STATUS: Readonly<Record<string, string>> = { '0': '未发布', '1': '成功', '2': '失败', '3': '进行中' }
/** The release statuses a Trigger is raised for; a release still in progress is only recorded. */
export const SETTLED = new Set(['1', '2'])

/**
 * The time of a record. `lone-cli` prints `YYYY-MM-DD HH:mm:ss` in Beijing time; read as the host's own zone it would shift
 * by however far the machine running the Source is from UTC+8, so that form is read as UTC+8.
 */
function loneTime(value: string | null | undefined): string {
  const text = value?.trim()
  if (!text) return new Date().toISOString()
  const printed = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(text)
  return isoTime(printed ? `${printed[1]}T${printed[2]}+08:00` : text)
}

/** A release record that reached success or failure, on the Thread of that release. */
export function releaseTrigger(source: string, release: Release, relType: string): Trigger {
  const at = loneTime(release.updated_at ?? release.created_at)
  const zone = release.hll_zone?.trim() ?? '', group = release.hll_group?.trim() ?? ''
  const lines = [
    `Lone 发布${release.status === '1' ? '成功' : '失败'}：${release.service ?? ''}（${relType === '1' ? 'ECS' : 'K8S'}）`,
    `发布记录：${release.id}${release.release_version ? ` · 版本 ${release.release_version}` : ''}${release.task_name ? ` · 任务 ${release.task_name}` : ''}`,
    zone ? `泳道：${zone}（多泳道发布）` : '泳道：无（常规发布）',
    group ? `分组：${group}` : '',
    release.build_id ? `构建：${release.build_id}${release.build_version ? ` · ${release.build_version}` : ''}` : '',
    release.build_branch ? `分支：${release.build_branch}` : '',
    release.user_name ? `操作人：${release.user_name}` : '',
    `时间：${at}`,
    release.extra ? `平台备注：${release.extra}` : '',
  ].filter(Boolean)
  return {
    id: key('lone-release', source, release.id, release.status), source, threads: [{ source, id: `release:${release.id}` }],
    actor: { source, id: '' }, human: false, at, text: lines.join('\n'),
    meta: { row: 'release', releaseId: release.id, appid: release.service ?? '', relType, status: release.status, zone, group,
      buildId: release.build_id ?? '', branch: release.build_branch ?? '', version: release.release_version ?? '', operator: release.user_name ?? '' },
  }
}

/** One key of an Apollo namespace that changed: added, removed, or given another value. */
export interface ApolloChange { key: string; before?: string; after?: string }

/** The keys of one Apollo namespace whose value changed between two reads. */
export function apolloChanges(before: Record<string, string>, after: Record<string, string>): ApolloChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(name =>
    before[name] === after[name] ? [] : [{ key: name, ...name in before ? { before: before[name] } : {}, ...name in after ? { after: after[name] } : {} }])
}

/** The changed keys of one Apollo namespace, on the Thread of that namespace. */
export function apolloTrigger(source: string, target: ApolloTarget, changes: readonly ApolloChange[], at = new Date().toISOString()): Trigger {
  const lines = [
    `Apollo 配置变更：${target.appid} / ${target.namespace}（分组 ${target.cluster}）`,
    ...changes.map(change => change.before === undefined ? `新增 ${change.key} = ${change.after}`
      : change.after === undefined ? `删除 ${change.key}（原值 ${change.before}）` : `修改 ${change.key}：${change.before} → ${change.after}`),
  ]
  return {
    id: key('lone-apollo', source, target.appid, target.namespace, target.cluster, JSON.stringify(changes)), source,
    threads: [{ source, id: `apollo:${target.appid}:${target.namespace}:${target.cluster}` }],
    actor: { source, id: '' }, human: false, at, text: lines.join('\n'),
    meta: { row: 'apollo', appid: target.appid, namespace: target.namespace, cluster: target.cluster, keys: changes.map(change => change.key) },
  }
}

/** A build artifact that appeared since the last read, on the Thread of that artifact. */
export function buildTrigger(source: string, appid: string, artifact: Artifact): Trigger {
  const at = loneTime(artifact.artifact_created_at)
  const lines = [
    `Lone 构建成功：${appid}`,
    `产物：${artifact.artifact_id}${artifact.short_name ? ` · ${artifact.short_name}` : ''}`,
    artifact.name ? `镜像：${artifact.name}` : '',
    artifact.build_branch ? `分支：${artifact.build_branch}` : '',
    artifact.build_version ? `构建版本：${artifact.build_version.trim()}` : '',
    artifact.pipeline_name ? `流水线：${artifact.pipeline_name}${artifact.pipeline_run_id ? ` #${artifact.pipeline_run_id}` : ''}` : '',
    artifact.build_created_by ? `构建人：${artifact.build_created_by}` : '',
    artifact.size ? `大小：${artifact.size}` : '',
    `时间：${at}`,
  ].filter(Boolean)
  return {
    id: key('lone-build', source, String(artifact.artifact_id)), source, threads: [{ source, id: `build:${artifact.artifact_id}` }],
    actor: { source, id: '' }, human: false, at, text: lines.join('\n'),
    meta: { row: 'build', artifactId: artifact.artifact_id, appid, branch: artifact.build_branch ?? '', image: artifact.name ?? '',
      pipeline: artifact.pipeline_name ?? '', operator: artifact.build_created_by ?? '' },
  }
}
