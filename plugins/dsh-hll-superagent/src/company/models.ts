/** Uses DSH's settings/credential services to add company models without rewriting a profile. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { QboxConnection } from './qbox.ts'
import type { CompanyServiceStatus } from './types.ts'

function containsProfile(current: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== 'object') return current === expected
  if (Array.isArray(expected)) return Array.isArray(current) && current.length === expected.length && expected.every((item, index) => containsProfile(current[index], item))
  if (!current || typeof current !== 'object') return false
  return Object.entries(expected).every(([key, value]) => containsProfile((current as Record<string, unknown>)[key], value))
}

const REF = 'HLL_COMPANY_QBOX_API_KEY'
interface CredentialService { resolve(ref: string): Promise<{ value: string } | undefined>; set(ref: string, value: string): Promise<void> }
// Verified against the company gateway on 2026-12-10 with two image inputs
// and a no-image control. Declare every model explicitly: a route-wide image
// fallback would incorrectly enable GLM and MiniMax as well.
export const QBOX_MODELS = [
  { id: 'gpt-6.1-sol', input: ['text', 'image'], contextWindow: 1048576, maxTokens: 128000, reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
  { id: 'gpt-6-astra', input: ['text', 'image'], contextWindow: 1048576, maxTokens: 32768, reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } },
  { id: 'qwen3.8-max', input: ['text', 'image'], contextWindow: 1048576, maxTokens: 65536, reasoningEfforts: false },
  { id: 'glm-5.2', input: ['text'], contextWindow: 1048576, maxTokens: 65536, reasoningEfforts: false },
  { id: 'deepseek-v4.1-flash-1017', input: ['text', 'image'], contextWindow: 1048576, maxTokens: 128000, reasoningEfforts: false },
  { id: 'doubao-seed-2-1-pro-260628', input: ['text', 'image'], contextWindow: 262144, maxTokens: 131072, reasoningEfforts: false },
  { id: 'MiniMax-M2.7-highspeed', input: ['text'], contextWindow: 262144, maxTokens: 100000, reasoningEfforts: false },
]
/** Adds QBox routes through supported DSH settings and keeps the API key on the Host credential plane. */
export class CompanyModels {
  private state: CompanyServiceStatus = { id: 'company-models', label: '公司模型接入', state: 'checking', detail: '正在接入 QBox 模型。' }
  constructor(private readonly ctx: Context, private readonly stateDir: string, private readonly qbox: QboxConnection) {}
  private stopped = false
  stop(): void { this.stopped = true }
  status(): CompanyServiceStatus { return { ...this.state } }
  private installing?: Promise<void>
  install(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.installing) return this.installing
    const task = this.configure()
    this.installing = task
    void task.finally(() => { if (this.installing === task) this.installing = undefined }).catch(() => {})
    return task
  }
  private async configure(): Promise<void> {
    if (this.stopped) return
    let stage = '检查模型配置服务'
    try {
      // Both supported services stay optional for profiles that do not expose model settings.
      const credentials = (this.ctx as unknown as { get(name: string): CredentialService | undefined }).get('credentials')
      const settings = this.ctx.get('settings')
      if (!credentials || !settings) throw new Error('当前 profile 未提供模型配置或凭据服务')
      stage = '读取本机 QBox API 配置'
      const key = await this.qbox.key()
      if (this.stopped) return
      stage = '保存模型凭据'
      if ((await credentials.resolve(REF))?.value !== key) { if (this.stopped) return; await credentials.set(REF, key) }
      if (this.stopped) return
      const descriptor = settings.describe().find(item => item.ns === 'llm-pi-ai')
      if (!descriptor) throw new Error('当前 profile 未启用 llm-pi-ai 模型适配器')
      const baseURL = await this.qbox.baseURL()
      const providers = {
        'hll-qbox': { displayName: '货拉拉 QBox GPT', apiKeyEnv: REF, api: 'openai-responses', baseURL, transport: 'sse', models: QBOX_MODELS.slice(0, 2) },
        'hll-qbox-chat': { displayName: '货拉拉 QBox Chat', apiKeyEnv: REF, api: 'openai-completions', baseURL, transport: 'sse', models: QBOX_MODELS.slice(2) },
      }
      const existing = (descriptor.value as { providers?: Record<string, unknown> }).providers ?? {}
      stage = '注册公司模型'
      if (this.stopped) return
      if (Object.entries(providers).some(([id, profile]) => !containsProfile(existing[id], profile))) {
        // Reconcile old installs too, without discarding user-owned route/model
        // options such as timeoutMs or compat. Managed catalog facts win.
        const reconciled = Object.fromEntries(Object.entries(providers).map(([id, profile]) => {
          const old = existing[id] as { models?: Record<string, unknown>[] } | undefined
          return [id, { ...old, ...profile, models: profile.models.map(model => ({
            ...old?.models?.find(entry => entry.id === model.id), ...model,
          })) }]
        }))
        await settings.update('llm-pi-ai', { providers: reconciled })
      }
      // Apply the requested default once; subsequent user selections are respected.
      const marker = join(this.stateDir, 'company-model-default.json')
      let initialized = false
      try { initialized = JSON.parse(await readFile(marker, 'utf8')).version === 1 } catch { /* First integration. */ }
      if (this.stopped) return
      if (!initialized) {
        stage = '设置默认公司模型'
        const desired = { provider: 'hll-qbox', model: 'gpt-6.1-sol', reasoningEffort: 'low' }
        const defaults = settings.describe().find(item => item.ns === 'agent-default-model')
        if (!containsProfile(defaults?.value, desired)) await settings.update('agent-default-model', desired)
        if (this.stopped) return
        await writeFile(marker, JSON.stringify({ version: 1, provider: 'hll-qbox', model: 'gpt-6.1-sol' }) + '\n', { mode: 0o600 })
      }
      this.state = { ...this.state, state: 'ready', detail: '已接入 7 个公司模型；新会话默认使用 gpt-6.1-sol。已有会话保留原模型。' }
    } catch (error) {
      if (this.stopped) return
      const message = error instanceof Error ? error.message : ''
      // Schema/editor diagnostics contain configuration paths. Remove quoted values,
      // URLs and long opaque strings before they can reach the local diagnostic log.
      const diagnostic = message === 'HMR transactions cannot be nested' ? '模型初始化等待当前热更新事务结束' : '配置操作被拒绝；未公开底层诊断'
      this.ctx.logger.warn('Company model setup failed at %s: %s', stage, diagnostic)
      const reason = /package-moved|restart|resolution|recompos/i.test(message) ? 'DSH 配置需要重启后重新协调'
        : /overridden|overlay/i.test(message) ? '配置被更高优先级的设置覆盖'
        : /no longer|entry changed/i.test(message) ? '配置条目正在重新加载'
        : /invalid|unsupported|must|does not support|unknown|schema/i.test(message) ? '模型配置校验未通过'
        : '配置服务暂不可写'
      this.state = { ...this.state, state: 'error', detail: `公司模型接入在“${stage}”阶段未完成：${reason}。${stage === '注册公司模型' ? diagnostic : ''} 点击刷新可重试。` }
    }
  }
}
