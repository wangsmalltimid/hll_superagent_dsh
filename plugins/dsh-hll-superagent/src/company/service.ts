/** Serializes refreshes and native login flows; credentials remain in each company's supported store. */
import type { CompanyStatus, CompanyServiceStatus } from './types.ts'
import { QboxConnection } from './qbox.ts'
import { createCompanyCliAdapter, type CompanyCliId, type CompanyCliResult } from './cli.ts'

export const CLI_LABELS: Record<string, string> = {
  'lapi-cli': 'LAPI 网关', 'lone-cli': 'Lone 发布平台', 'monitor-cli': 'Monitor 监控', 'dms-cli': 'DMS 数据平台',
  'hll-sso': 'HLL SSO', 'qbox-cli': 'QBox CLI', 'lark-cli': '飞书用户授权', 'jaf-cli': 'JAF 调用平台',
}
const nativeBrowser = new Set(['lapi-cli', 'lone-cli', 'monitor-cli', 'dms-cli', 'hll-sso'])
/**
 * lapi-cli, monitor-cli and lone-cli read the same `hll-cli` Keychain entry
 * (`sso-token:<env>`), so one browser SSO login authenticates all three.
 * dms-cli keeps its own long-lived account token and is therefore not in this group.
 */
export const SHARED_SSO_CLIS: readonly string[] = ['lapi-cli', 'monitor-cli', 'lone-cli']
const SHARED_SSO = new Set(SHARED_SSO_CLIS)
export function cliStatus(result: CompanyCliResult): CompanyServiceStatus {
  const state = !result.available ? 'missing' : result.status === 'authenticated' ? 'ready'
    : result.status === 'unauthenticated' ? 'login_required' : 'error'
  return { id: result.id, label: CLI_LABELS[result.id] ?? result.id, state, detail: result.message,
    login: nativeBrowser.has(result.id) }
}
export interface CompanyDependencies {
  qbox: Pick<QboxConnection, 'status' | 'refresh' | 'openLogin'>
  cli: ReturnType<typeof createCompanyCliAdapter>
  /** Additional independently authorized integrations such as GitLab's PAT. */
  additional?: () => Promise<CompanyServiceStatus[]>
  now?: () => number
}
/** Coordinates independent credential owners, deduplicates refreshes, and publishes credential-free status snapshots. */
export class CompanyServices {
  private current: CompanyStatus = { revision: 0, phase: 'idle', services: [], loginRequired: false, updatedAt: new Date().toISOString() }
  private checking?: Promise<CompanyStatus>
  private logins = new Map<string, Promise<void>>()
  private refreshAfter = false
  private stopped = false
  private timer?: ReturnType<typeof setInterval>
  private signature = ''
  private rejected = new Set<string>()
  constructor(private readonly deps: CompanyDependencies = { qbox: new QboxConnection(), cli: createCompanyCliAdapter() }) {}
  status(): CompanyStatus { return structuredClone(this.current) }
  private publish(services: CompanyServiceStatus[], phase?: CompanyStatus['phase']): CompanyStatus {
    if (this.stopped) return this.status()
    const loginRequired = services.some(service => service.state === 'login_required')
    const state = phase ?? (this.logins.size ? 'refreshing' : loginRequired ? 'login_required'
      : services.some(service => service.state === 'error') ? 'error' : 'ready')
    // Revisions change only with meaningful status, never because a polling timestamp advanced.
    const signature = JSON.stringify({ services, loginRequired })
    const revision = signature === this.signature ? this.current.revision : this.current.revision + 1
    this.signature = signature
    this.current = { revision, phase: state, services, loginRequired, updatedAt: new Date(this.deps.now?.() ?? Date.now()).toISOString() }
    return this.status()
  }
  start(): void {
    void this.refresh().catch(() => {})
    this.timer = setInterval(() => { void this.refresh().catch(() => {}) }, 60_000)
    this.timer.unref()
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.deps.cli.stop() }
  refresh(): Promise<CompanyStatus> {
    if (this.stopped) return Promise.resolve(this.status())
    if (this.checking) return this.checking
    this.current = { ...this.current, phase: this.logins.size ? 'refreshing' : 'checking' }
    const task = this.check()
    this.checking = task
    void task.finally(() => {
      if (this.checking === task) this.checking = undefined
      if (this.refreshAfter && !this.stopped) { this.refreshAfter = false; void this.refresh().catch(() => {}) }
    }).catch(() => {})
    return task
  }
  private async check(): Promise<CompanyStatus> {
    let discoveryFailed = false
    const discovered = await this.deps.cli.discover().catch(() => { discoveryFailed = true; return [] })
    if (this.stopped) return this.status()
    const [qbox, results, extra] = await Promise.all([
      this.deps.qbox.refresh().catch((): CompanyServiceStatus => ({ id: 'qbox', label: 'QBox 公司模型', state: 'error', login: true, detail: 'QBox 状态检查失败，请打开客户端后重试。' })),
      Promise.all(discovered.map(async info => {
        try { return cliStatus(await this.deps.cli.refresh(info.id)) }
        catch { return { id: info.id, label: CLI_LABELS[info.id] ?? info.id, state: 'error' as const, detail: 'CLI 状态检查失败，请重试。', login: info.supportsLogin } }
      })),
      this.deps.additional?.().catch(() => []) ?? [],
    ])
    const discoveryErrors: CompanyServiceStatus[] = discoveryFailed
      ? [{ id: 'company-cli-discovery', label: '公司 CLI 检测', state: 'error', detail: '无法检测公司 CLI 安装，请检查本机环境后刷新。' }] : []
    const services = [qbox, ...results, ...extra, ...discoveryErrors].map(service => {
      // QBox CLI uses the same supported local session bridge, not a separate auth command.
      if (service.id === 'qbox-cli' && service.state !== 'missing') return {
        ...service, state: qbox.state, detail: `使用 QBox 客户端登录态。${qbox.detail}`, login: false,
      }
      return this.rejected.has(service.id)
        ? { ...service, state: 'login_required' as const, detail: '服务请求确认登录态已失效，请完成公司登录后重试。' } : service
    })
    return this.publish(services)
  }
  /** A live 401 is stronger evidence than a CLI's local cached status. */
  requireLogin(service: string): void {
    this.rejected.add(service)
    const services = this.current.services.map(item => item.id === service
      ? { ...item, state: 'login_required' as const, detail: '服务请求确认登录态已失效，请完成公司登录后重试。' } : item)
    this.publish(services)
  }
  private loginAll(): CompanyStatus {
    if (this.logins.size) return this.status()
    this.current = { ...this.current, phase: 'refreshing' }
    const task = (async () => {
      const qbox = await this.deps.qbox.status()
      if (qbox.state !== 'ready' && qbox.state !== 'missing') await this.deps.qbox.openLogin().catch(() => {})
      // Each official client owns token verification and business-token exchange.
      // The browser can reuse its SSO cookie; DSH never copies one service's token into another.
      const installed = await this.deps.cli.discover()
      const available = installed.filter(info => info.available && info.supportsLogin)
      const needsLogin = (id: string) => this.current.services.find(item => item.id === id)?.state !== 'ready'
      // One Keychain-backed SSO login covers every CLI that reads the shared token;
      // running their own logins would open the same window once per service.
      const shared = SHARED_SSO_CLIS.filter(id => available.some(info => info.id === id))
      if (shared.length > 0 && shared.some(needsLogin)) {
        const result = await this.deps.cli.openLogin(shared[0] as CompanyCliId).catch(() => undefined)
        if (result?.status === 'authenticated') for (const id of SHARED_SSO_CLIS) this.rejected.delete(id)
      }
      if (this.stopped) return
      for (const info of available) {
        if (this.stopped) break
        if (SHARED_SSO.has(info.id) || !needsLogin(info.id)) continue
        const result = await this.deps.cli.openLogin(info.id).catch(() => undefined)
        if (result?.status === 'authenticated') this.rejected.delete(info.id)
      }
      if (this.stopped) return
      const refreshed = await this.deps.qbox.refresh()
      if (refreshed.state === 'ready') this.rejected.delete('qbox')
    })().catch(() => {}).finally(() => {
      this.logins.delete('all')
      if (!this.stopped) {
        if (this.checking) this.refreshAfter = true
        else void this.refresh().catch(() => {})
      }
    })
    this.logins.set('all', task)
    return this.status()
  }
  login(service: string): CompanyStatus {
    if (this.stopped) throw new Error('公司服务已停止')
    if (service === 'all') return this.loginAll()
    if (this.logins.has('all')) return this.status()
    const known = this.current.services.find(item => item.id === service)
    if (!known?.login) throw new Error('此服务使用独立授权，请按状态说明完成登录')
    // The Keychain-backed CLIs share one browser flow. Concurrent buttons and agents never
    // open multiple SSO windows, and logging in one also authorizes its group.
    const group = SHARED_SSO.has(service) ? 'shared-sso' : service
    if (this.logins.has(group)) return this.status()
    this.current = { ...this.current, phase: 'refreshing' }
    const task = (async () => {
      if (service === 'qbox') await this.deps.qbox.openLogin()
      else {
        const result = await this.deps.cli.openLogin(service as CompanyCliId)
        if (result.status === 'error' || result.status === 'unsupported' || result.status === 'unauthenticated') throw new Error(result.message)
      }
      // A shared login authorizes every service reading the same token; unrelated ones stay independent.
      if (SHARED_SSO.has(service)) for (const id of SHARED_SSO_CLIS) this.rejected.delete(id)
      else this.rejected.delete(service)
    })().catch(() => {
      const services = this.current.services.map(item => item.id === service
        ? { ...item, state: 'login_required' as const, detail: '登录未完成或已取消，请再次打开公司登录窗口。' } : item)
      this.publish(services)
    }).finally(() => {
      this.logins.delete(group)
      if (!this.stopped) {
        if (this.checking) this.refreshAfter = true
        else void this.refresh().catch(() => {})
      }
    })
    this.logins.set(group, task)
    return this.status()
  }
}
