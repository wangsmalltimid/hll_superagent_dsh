/** QBox's local gateway owns model cookies; we only read its fixed local API key on the Host. */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { CompanyServiceStatus } from './types.ts'

const exec = promisify(execFile)
export interface QboxConfig { port: number; keyFile: string; appPath: string; sessionUrl: string }
export function loopbackUrl(raw: string): URL {
  const url = new URL(raw)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password)
    throw new Error('QBox 连接必须使用本机 HTTP 地址')
  return url
}
/** Reads only the supported local QBox session endpoints and opens the official login application. */
export class QboxConnection {
  constructor(private readonly file = join(homedir(), '.config/qbox-api/config.json'),
    private readonly request: typeof fetch = fetch,
    private readonly execute: (program: string, args: string[]) => Promise<unknown> = (program, args) => exec(program, args, { timeout: 30_000 })) {}
  async config(): Promise<QboxConfig> {
    const raw: unknown = JSON.parse(await readFile(this.file, 'utf8'))
    const value = raw as Partial<QboxConfig>
    if (!Number.isInteger(value.port) || value.port! < 1 || value.port! > 65535 || typeof value.keyFile !== 'string' || !isAbsolute(value.keyFile)
      || typeof value.appPath !== 'string' || !isAbsolute(value.appPath) || typeof value.sessionUrl !== 'string')
      throw new Error('QBox API 本机配置不完整')
    loopbackUrl(value.sessionUrl)
    return value as QboxConfig
  }
  async key(): Promise<string> {
    const config = await this.config()
    const key = (await readFile(config.keyFile, 'utf8')).trim()
    if (!key || /[\r\n]/.test(key)) throw new Error('QBox API 本机密钥不可用')
    return key
  }
  async baseURL(): Promise<string> { return `http://127.0.0.1:${(await this.config()).port}/v1` }
  private async json(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    loopbackUrl(url)
    const response = await this.request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error(`QBox 本机接口返回 HTTP ${response.status}`)
    return await response.json() as Record<string, unknown>
  }
  async status(): Promise<CompanyServiceStatus> {
    const base = { id: 'qbox', label: 'QBox 公司模型', login: true }
    let config: QboxConfig
    try { config = await this.config() }
    catch (error) { return { ...base, state: 'missing', detail: '未找到可用的 QBox API 安装；请先按接入文档安装 QBox API。' } }
    try {
      const health = await this.json(`http://127.0.0.1:${config.port}/health`)
      if (health.service !== 'qbox-api') return { ...base, state: 'error', detail: '本机端口上的服务不是 QBox API。' }
      // A cached cookie is not evidence of a valid current QBox session.
      let session: Record<string, unknown>
      try { session = await this.json(config.sessionUrl) }
      catch { return { ...base, state: 'login_required', detail: '读不到 QBox 当前登录态。请打开公司登录窗口并完成登录，系统会自动重新检查。' } }
      if (session.loginRequired || typeof session.hllIdentifier !== 'string' || !session.hllIdentifier)
        return { ...base, state: 'login_required', detail: '公司登录已失效，请在 QBox 窗口完成登录；模型 API Key 保持不变。' }
      const state = (health.session as { state?: string } | undefined)?.state
      if (state === 'login_required') return { ...base, state: 'login_required', detail: '模型网关需要更新公司登录态。' }
      return { ...base, state: 'ready', detail: '本机 QBox 登录态可读取；模型网关会在请求时验证并自动刷新。' }
    } catch {
      return { ...base, state: 'error', detail: '暂时无法连接 QBox 或 QBox API。打开 QBox 后点击刷新登录状态。' }
    }
  }
  async refresh(): Promise<CompanyServiceStatus> {
    const status = await this.status()
    if (status.state !== 'ready' && status.state !== 'login_required') return status
    try {
      const config = await this.config()
      await this.json(`http://127.0.0.1:${config.port}/admin/refresh`, { method: 'POST', headers: { authorization: `Bearer ${await this.key()}` } })
      return await this.status()
    } catch { return { id: 'qbox', label: 'QBox 公司模型', state: 'login_required', login: true, detail: '请在 QBox 完成公司登录，然后刷新。' } }
  }
  async openLogin(): Promise<void> {
    const config = await this.config()
    if (process.platform !== 'darwin') throw new Error('当前系统请手动打开 QBox 完成公司登录')
    await this.execute('/usr/bin/open', [config.appPath])
  }
}
