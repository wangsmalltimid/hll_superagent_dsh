import { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { Button, Icon, Tag, type TagTone } from './controls.tsx'
import CONTROL_STYLES from './client.css?raw'
import STYLES from './company.css?raw'

export interface CompanyStatus {
  revision: number
  phase: 'idle' | 'checking' | 'refreshing' | 'login_required' | 'ready' | 'error'
  services: { id: string; label: string; state: 'ready' | 'login_required' | 'missing' | 'error' | 'checking'; detail: string; login?: boolean }[]
  loginRequired: boolean
  updatedAt: string
}
const zh = {
  title: '公司服务', intro: '在公司窗口完成登录后，系统会逐项刷新支持的服务；独立授权会保留状态说明。',
  loginAll: '登录并刷新公司服务',
  refresh: '刷新状态', refreshing: '正在刷新…', loading: '正在读取公司服务状态…',
  idle: '尚未检查', checking: '正在检查', ready: '已就绪', login_required: '需要登录',
  missing: '未安装', error: '发生错误', login: '打开登录窗口', opening: '正在打开…',
  empty: '暂无公司服务。', updated: '最近更新', stale: '以下是上次成功读取的状态。',
  promptTitle: '公司服务需要登录', promptIntro: '在公司窗口完成登录后，系统会逐项刷新支持的服务；独立授权会保留状态说明。',
  later: '稍后处理', close: '关闭登录提示', opened: '已请求打开系统登录窗口。在公司窗口完成登录后，系统会逐项刷新支持的服务；独立授权会保留状态说明。',
  networkError: '无法连接公司服务，请检查连接后重试。', invalidResponse: '公司服务返回了无法识别的状态，请重试。',
  requestError: '公司服务请求失败',
} as const
export type CompanyTextKey = `company.${keyof typeof zh}`
export interface CompanyProps { t?: (key: CompanyTextKey) => string }
function translate(t: CompanyProps['t']) {
  return (key: keyof typeof zh) => {
    const name = `company.${key}` as CompanyTextKey
    const value = t?.(name)
    return value && value !== name ? value : zh[key]
  }
}
interface Snapshot { status?: CompanyStatus; error?: string; busy?: 'refresh' | string; notice?: boolean; dismissed?: number }
let snapshot: Snapshot = {}
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
let queue = Promise.resolve()
let polling = false
let generation = 0
const publish = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener() }
const getSnapshot = () => snapshot
function validStatus(value: unknown): value is CompanyStatus {
  if (!value || typeof value !== 'object') return false
  const v = value as CompanyStatus
  return Number.isFinite(v.revision) && ['idle', 'checking', 'refreshing', 'login_required', 'ready', 'error'].includes(v.phase)
    && typeof v.loginRequired === 'boolean' && typeof v.updatedAt === 'string' && Array.isArray(v.services)
    && v.services.every(s => s && typeof s.id === 'string' && typeof s.label === 'string' && typeof s.detail === 'string'
      && ['ready', 'login_required', 'missing', 'error', 'checking'].includes(s.state)
      && (s.login === undefined || typeof s.login === 'boolean'))
}
async function request(path: 'status' | 'refresh' | 'login', service?: string) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await fetch(`/hll-superagent/company/${path}`, {
      method: path === 'status' ? 'GET' : 'POST', signal: controller.signal,
      headers: { 'x-hll-superagent-request': '1', ...(path === 'status' ? {} : { 'content-type': 'application/json' }) },
      ...(path === 'status' ? {} : { body: JSON.stringify(path === 'login' ? { service } : {}) }),
    })
    const value: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const detail = value && typeof value === 'object' && 'error' in value && typeof value.error === 'string' ? value.error : ''
      throw new Error(detail || `${zh.requestError}（${response.status}）`)
    }
    if (!validStatus(value)) throw new Error(zh.invalidResponse)
    return value
  } catch (failure) {
    if (failure instanceof TypeError || (failure instanceof Error && failure.name === 'AbortError')) throw new Error(zh.networkError)
    throw failure
  } finally { clearTimeout(timeout) }
}
function schedule() {
  clearTimeout(timer)
  if (listeners.size) timer = setTimeout(poll, 10_000)
}
function poll() {
  if (polling || !listeners.size) return
  polling = true
  const current = generation
  queue = queue.then(async () => {
    if (current !== generation || !listeners.size) return
    try {
      const status = await request('status')
      if (current === generation) publish({ ...snapshot, status, error: undefined })
    } catch (failure) {
      if (current === generation) publish({ ...snapshot, error: failure instanceof Error ? failure.message : zh.networkError })
    }
  }).finally(() => { polling = false; if (current !== generation && listeners.size) poll(); else schedule() })
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) poll()
  return () => {
    listeners.delete(listener)
    if (!listeners.size) { clearTimeout(timer); generation++ }
  }
}
function useCompany() { return useSyncExternalStore(subscribe, getSnapshot, getSnapshot) }
function actOnCompany(path: 'refresh' | 'login', service?: string) {
  if (snapshot.busy || snapshot.status?.phase === 'refreshing') return
  clearTimeout(timer)
  publish({ ...snapshot, busy: path === 'refresh' ? 'refresh' : `login:${service}`, error: undefined, notice: false })
  queue = queue.then(async () => {
    try {
      const status = await request(path, service)
      publish({ ...snapshot, status, error: undefined, notice: path === 'login' })
    } catch (failure) {
      publish({ ...snapshot, error: failure instanceof Error ? failure.message : zh.networkError })
    } finally { publish({ ...snapshot, busy: undefined }); schedule() }
  })
}
const tone: Record<CompanyStatus['services'][number]['state'], TagTone> = {
  ready: 'success', login_required: 'warning', missing: 'neutral', error: 'danger', checking: 'info',
}
function ServiceList({ state, text }: { state: Snapshot; text: ReturnType<typeof translate> }) {
  const { status, busy } = state
  return <ul className="hll-company-services" aria-label={text('title')}>
    {status?.services.map(service => <li className="hll-company-service" key={service.id}>
      <div className="hll-company-service-main">
        <div className="hll-company-service-heading"><h3>{service.label || service.id}</h3><Tag tone={tone[service.state]}>{text(service.state)}</Tag></div>
        {service.detail && <p>{service.detail}</p>}
      </div>
      {service.login && <Button variant={service.state === 'login_required' ? 'primary' : 'outline'} disabled={!!busy || status?.phase === 'refreshing'}
        aria-label={`${text('login')}：${service.label || service.id}`} icon={<Icon name="external" />}
        onClick={() => actOnCompany('login', service.id)}>
        {busy === `login:${service.id}` ? text('opening') : text('login')}
      </Button>}
    </li>)}
  </ul>
}
function StatusContent({ state, text }: { state: Snapshot; text: ReturnType<typeof translate> }) {
  return <>
    {state.error && <div className="hll-company-error" role="alert"><p>{state.error}</p>{state.status && <p>{text('stale')}</p>}</div>}
    {state.notice && <p className="hll-company-hint" role="status">{text('opened')}</p>}
    {!state.status ? !state.error && <p className="hll-company-hint" role="status">{text('loading')}</p>
      : state.status.services.length ? <ServiceList state={state} text={text} /> : <p className="hll-company-hint">{text('empty')}</p>}
  </>
}
function RefreshButton({ state, text }: { state: Snapshot; text: ReturnType<typeof translate> }) {
  const busy = !!state.busy || state.status?.phase === 'refreshing' || state.status?.phase === 'checking'
  return <Button variant="outline" icon={<Icon name="refresh" />} disabled={busy} onClick={() => actOnCompany('refresh')}>
    {busy ? text('refreshing') : text('refresh')}
  </Button>
}
function LoginAllButton({ state, text }: { state: Snapshot; text: ReturnType<typeof translate> }) {
  return <Button variant="primary" icon={<Icon name="external" />} disabled={!!state.busy || state.status?.phase === 'refreshing'}
    onClick={() => actOnCompany('login', 'all')}>
    {state.busy === 'login:all' ? text('opening') : text('loginAll')}
  </Button>
}
/** Standalone page; shares its single 10-second status poll with the shell overlay. */
export function CompanyPanel({ t }: CompanyProps = {}) {
  const state = useCompany(), text = translate(t)
  const date = state.status?.updatedAt ? new Date(state.status.updatedAt) : undefined
  return <section className="hll-company hll-company-panel" aria-label={text('title')}>
    <style>{CONTROL_STYLES}{STYLES}</style>
    <div className="hll-company-column">
      <header className="hll-company-header"><div><h1>{text('title')}</h1><p>{text('intro')}</p></div>
        <div className="hll-company-actions" role="group" aria-label={text('title')}><RefreshButton state={state} text={text} /><LoginAllButton state={state} text={text} /></div>
      </header>
      {state.status && <div className="hll-company-summary" role="status"><Tag tone={state.status.phase === 'ready' ? 'success' : state.status.phase === 'error' ? 'danger' : 'neutral'}>{text(state.status.phase === 'refreshing' ? 'refreshing' : state.status.phase)}</Tag>
        {date && !Number.isNaN(date.getTime()) && <span>{text('updated')} <time dateTime={state.status!.updatedAt}>{date.toLocaleString()}</time></span>}
      </div>}
      <StatusContent state={state} text={text} />
    </div>
  </section>
}
/** Native dialog stays inside shell.overlay; dismissals persist for the current status revision. */
export function CompanyOverlay({ t }: CompanyProps = {}) {
  const state = useCompany(), text = translate(t), dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId(), descriptionId = useId()
  const open = !!state.status?.loginRequired && state.dismissed !== state.status.revision
  const dismiss = () => publish({ ...snapshot, dismissed: snapshot.status?.revision })
  useEffect(() => {
    const element = dialog.current
    if (!element || !open) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    element.showModal()
    return () => { if (element.open) element.close(); if (opener?.isConnected) opener.focus() }
  }, [open])
  return <dialog ref={dialog} className="hll-company hll-company-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dismiss()
    } }}>
    <style>{CONTROL_STYLES}{STYLES}</style>
    <div className="hll-company-dialog-head"><h2 id={titleId}>{text('promptTitle')}</h2><Button aria-label={text('close')} onClick={dismiss} icon={<Icon name="close" />} /></div>
    <p className="hll-company-hint" id={descriptionId}>{text('promptIntro')}</p>
    <div className="hll-company-dialog-body"><StatusContent state={state} text={text} /></div>
    <footer className="hll-company-dialog-footer"><Button onClick={dismiss}>{text('later')}</Button><RefreshButton state={state} text={text} /><LoginAllButton state={state} text={text} /></footer>
  </dialog>
}
