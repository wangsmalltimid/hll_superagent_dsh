// @vitest-environment jsdom
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CompanyStatus } from '../src/client/company.tsx'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement, root: Root
let status: CompanyStatus
let ui: typeof import('../src/client/company.tsx')
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
const ready = (): CompanyStatus => ({ revision: 1, phase: 'ready', loginRequired: false, updatedAt: '2026-12-10T02:00:00Z',
  services: [{ id: 'sso', label: '公司账号', state: 'ready', detail: '连接正常', login: true }] })
const required = (revision = 2): CompanyStatus => ({ ...ready(), revision, phase: 'login_required', loginRequired: true,
  services: [{ id: 'sso', label: '公司账号', state: 'login_required', detail: '登录已过期', login: true }] })
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve() }) }
const mount = async (both = false) => {
  await act(async () => { root.render(<><ui.CompanyPanel />{both && <ui.CompanyOverlay />}</>) })
  await flush()
}
const button = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(element => element.textContent === label || element.getAttribute('aria-label') === label)!
const click = async (element: HTMLButtonElement) => { expect(element).toBeTruthy(); await act(async () => { element.click() }); await flush() }
const advance = async (ms = 10_000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }); await flush() }
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  status = ready()
  fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(status)))
  vi.stubGlobal('fetch', fetcher)
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) {
    this.setAttribute('open', ''); this.querySelector<HTMLButtonElement>('button')?.focus()
  } })
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function(this: HTMLDialogElement) {
    this.removeAttribute('open')
  } })
  ui = await import('../src/client/company.tsx')
  container = document.createElement('div'); document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => { root.unmount() }); container.remove()
  vi.useRealTimers(); vi.unstubAllGlobals()
})

it('shares one immediate request and one 10-second poll across panel and overlay, and stops on unmount', async () => {
  await mount(true)
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0]).toMatchObject(['/hll-superagent/company/status', {
    method: 'GET', headers: { 'x-hll-superagent-request': '1' },
  }])
  expect(container.textContent).toContain('连接正常')
  expect(container.querySelector('dialog')?.open).toBe(false)
  await advance(9999); expect(fetcher).toHaveBeenCalledTimes(1)
  await advance(1); expect(fetcher).toHaveBeenCalledTimes(2)
  await act(async () => { root.render(null) })
  await advance(30_000); expect(fetcher).toHaveBeenCalledTimes(2)
})

it('automatically prompts in the slot, preserves focus, dismisses via Escape once per revision, and closes when ready', async () => {
  const opener = document.createElement('button'); document.body.append(opener); opener.focus()
  // Keep the opener outside the React-owned subtree so it survives mounting.
  status = required()
  await mount(true)
  const dialog = container.querySelector('dialog')!
  expect(dialog.open).toBe(true)
  expect(container.contains(dialog)).toBe(true)
  expect(document.body.querySelectorAll('dialog')).toHaveLength(1)
  expect(dialog.contains(document.activeElement)).toBe(true)
  await act(async () => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })) })
  expect(dialog.open).toBe(false)
  expect(document.activeElement).toBe(opener)
  await advance(); expect(dialog.open).toBe(false)
  status = required(3)
  await advance(); expect(dialog.open).toBe(true)
  status = { ...ready(), revision: 4 }
  await advance(); expect(dialog.open).toBe(false)
  opener.remove()
})

it('keeps dismissal across overlay remount and supports explicit close', async () => {
  status = required()
  await mount(true)
  await click(button('关闭登录提示', container.querySelector('dialog')!))
  await mount(false); await mount(true)
  expect(container.querySelector('dialog')?.open).toBe(false)
  status = required(3); await advance()
  await click(button('稍后处理', container.querySelector('dialog')!))
  expect(container.querySelector('dialog')?.open).toBe(false)
})

it('posts JSON refresh and service login with the request header and shows the returned state', async () => {
  await mount()
  status = required()
  await click(button('刷新状态'))
  expect(fetcher.mock.calls.at(-1)).toMatchObject(['/hll-superagent/company/refresh', {
    method: 'POST', headers: { 'x-hll-superagent-request': '1', 'content-type': 'application/json' }, body: '{}',
  }])
  expect(container.textContent).toContain('登录已过期')
  await click(button('打开登录窗口：公司账号'))
  expect(fetcher.mock.calls.at(-1)).toMatchObject(['/hll-superagent/company/login', {
    method: 'POST', headers: { 'x-hll-superagent-request': '1', 'content-type': 'application/json' }, body: '{"service":"sso"}',
  }])
  expect(container.textContent).toContain('已请求打开系统登录窗口')
})

it('offers unified login from panel and overlay and sends the all service request', async () => {
  status = required()
  await mount(true)
  const label = '登录并刷新公司服务'
  const hint = '在公司窗口完成登录后，系统会逐项刷新支持的服务；独立授权会保留状态说明。'
  expect(container.querySelector('header')?.textContent).toContain(hint)
  expect(container.querySelector('dialog')?.textContent).toContain(hint)
  for (const scope of [container.querySelector('header')!, container.querySelector('dialog footer')!]) {
    await click(button(label, scope))
    expect(fetcher.mock.calls.at(-1)).toMatchObject(['/hll-superagent/company/login', {
      method: 'POST', headers: { 'x-hll-superagent-request': '1', 'content-type': 'application/json' }, body: '{"service":"all"}',
    }])
  }
})

it('disables unified and individual logins while the backend is refreshing, then enables them after polling', async () => {
  status = { ...required(), phase: 'refreshing' }
  await mount(true)
  const logins = () => [...container.querySelectorAll<HTMLButtonElement>('button')]
    .filter(element => element.textContent === '登录并刷新公司服务' || element.getAttribute('aria-label') === '打开登录窗口：公司账号')
  expect(logins()).toHaveLength(4)
  expect(logins().every(element => element.disabled)).toBe(true)
  const requests = fetcher.mock.calls.length
  for (const element of logins()) await click(element)
  expect(fetcher).toHaveBeenCalledTimes(requests)
  status = required(3)
  await advance()
  expect(logins().every(element => !element.disabled)).toBe(true)
})

it('disables duplicate actions while pending and keeps readable errors and stale status on failure', async () => {
  await mount()
  let fail!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise(resolve => { fail = resolve }))
  await click(button('刷新状态'))
  expect(button('正在刷新…').disabled).toBe(true)
  expect(button('打开登录窗口：公司账号').disabled).toBe(true)
  await act(async () => { fail(new Response(JSON.stringify({ error: '登录窗口启动失败。'.repeat(40) }), { status: 500 })) })
  await flush()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('登录窗口启动失败。'.repeat(40))
  expect(container.textContent).toContain('以下是上次成功读取的状态')
  expect(container.textContent).toContain('连接正常')
  expect(button('刷新状态').disabled).toBe(false)
})

it('covers loading, empty, all service states, long mixed text, and optional login capability', async () => {
  let respond!: (response: Response) => void
  fetcher.mockImplementationOnce(() => new Promise(resolve => { respond = resolve }))
  await mount()
  expect(container.textContent).toContain('正在读取公司服务状态')
  status = { ...ready(), services: [] }
  await act(async () => { respond(new Response(JSON.stringify(status))) })
  await flush()
  expect(container.textContent).toContain('暂无公司服务')
  const long = 'SuperLongUnbrokenOrganizationName1234567890公司服务'.repeat(12)
  status = { ...ready(), phase: 'checking', services: (['ready', 'checking', 'missing', 'error', 'login_required'] as const)
    .map(state => ({ id: state, label: long, state, detail: `https://example.com/${long}` })) }
  await advance()
  expect(container.querySelectorAll('.hll-company-service')).toHaveLength(5)
  for (const label of ['已就绪', '正在检查', '未安装', '发生错误', '需要登录']) expect(container.textContent).toContain(label)
  expect(container.textContent).toContain(long)
  expect(container.querySelectorAll('.hll-company-service button')).toHaveLength(0)
})

it('recovers after network and malformed status failures', async () => {
  fetcher.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await mount()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('无法连接公司服务')
  fetcher.mockResolvedValueOnce(new Response('{"phase":"ready"}'))
  await advance()
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('无法识别的状态')
  await advance()
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('连接正常')
})

it('starts promptly through StrictMode effect replay without duplicate polling or dismissal', async () => {
  status = required()
  await act(async () => { root.render(<StrictMode><ui.CompanyPanel /><ui.CompanyOverlay /></StrictMode>) })
  await flush()
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(container.querySelector('dialog')?.open).toBe(true)
  await advance()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(container.querySelector('dialog')?.open).toBe(true)
})

it('accepts translated text and defaults missing keys to Chinese', async () => {
  await act(async () => { root.render(<ui.CompanyPanel t={key => key === 'company.title' ? 'Company services' : key} />) })
  await flush()
  expect(container.querySelector('h1')?.textContent).toBe('Company services')
  expect(button('刷新状态')).toBeTruthy()
})
