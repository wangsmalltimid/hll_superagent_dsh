import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDashboard, registerDashboard, STATUS_PATH, RECENT_RUN_LIMIT } from '../lib/dashboard.js'

function fixture(options = {}) {
  const providers = {
    codex: { command: 'codex', env: { API_KEY: 'private-env-secret' }, args: ['private-argument'] },
    missing: { command: 'absent' },
    warning: { command: 'agent' },
  }
  const availability = {
    codex: { registered: true, auth: { ok: true, note: 'auth.json present (validity verified at call time)' } },
    missing: { registered: false, auth: { ok: true, note: 'no auth required' } },
    warning: { registered: true, auth: { ok: false, note: 'login artifacts missing' } },
  }
  const bindings = new Map()
  const dashboard = createDashboard({ providers, availability, bindings, now: () => new Date('2026-12-08T07:00:00Z'), ...options })
  return { dashboard, providers, availability, bindings }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function route(dashboard) {
  let registered, dispose, requested
  const webCtx = {
    webServer: { register(value) { registered = value; return () => { dispose = true } } },
    effect(callback) { this.cleanup = callback() },
  }
  registerDashboard({ inject(deps, callback) { requested = deps; callback(webCtx) } }, dashboard)
  assert.deepEqual(requested, ['webServer'])
  assert.equal(registered.kind, 'exact')
  assert.equal(registered.path, STATUS_PATH)
  return { handler: registered.handler, cleanup() { webCtx.cleanup(); assert.equal(dispose, true) } }
}

function exchange(handler, overrides = {}, peer) {
  const req = { method: 'GET', headers: { host: '127.0.0.1:3082' }, socket: { remoteAddress: '127.0.0.1' }, ...overrides }
  const res = { writeHead(status, headers) { this.status = status; this.headers = headers }, end(body) { this.body = body } }
  handler(req, res, peer)
  return res
}

test('snapshot selects only the public contract and preserves availability auth hints', () => {
  const { dashboard } = fixture()
  const data = dashboard.snapshot()
  assert.equal(data.updatedAt, '2026-12-08T07:00:00.000Z')
  assert.deepEqual(data.providers.map((p) => p.status), ['ready', 'missing', 'warning'])
  assert.deepEqual(data.providers[0], {
    id: 'codex', label: 'Codex', command: 'codex', registered: true, status: 'ready', reason: 'Command available.',
    auth: { ok: true, note: 'auth.json present (validity verified at call time)' }, running: 0,
  })
  assert.deepEqual(data.children, [])
  assert.deepEqual(data.runs, [])
  assert.ok(!JSON.stringify(data).includes('private'))
})

test('observed one-shot submits preserve receiver, arguments, outputs and running counts', async () => {
  const { dashboard } = fixture()
  const pending = deferred()
  const remote = { threadId: 'private-remote-id' }
  const controller = new AbortController()
  const args = [remote, 'private-task-text', controller.signal, '/workspace', { model: 'test-model' }]
  const bridge = { submit(...received) { assert.equal(this, bridge); assert.deepEqual(received, args); return pending.promise } }
  assert.equal(dashboard.observeBridge('codex', bridge), bridge)
  const promise = bridge.submit(...args)
  let data = dashboard.snapshot()
  assert.equal(data.providers[0].running, 1)
  assert.equal(data.providers[0].status, 'running')
  assert.equal(data.children.length, 0)
  assert.deepEqual(data.runs[0], { id: 'run-1', product: 'codex', status: 'running', startedAt: data.updatedAt, finishedAt: null })
  const result = { text: 'private-output', stopReason: 'completed' }
  pending.resolve(result)
  assert.equal(await promise, result)
  data = dashboard.snapshot()
  assert.equal(data.providers[0].running, 0)
  assert.equal(data.providers[0].status, 'ready')
  assert.equal(data.runs[0].status, 'completed')
  assert.equal(data.runs[0].finishedAt, data.updatedAt)
  assert.ok(!JSON.stringify(data).includes('private'))
})

test('continuable child metadata follows submit state without exposing remote data', async () => {
  const { dashboard, bindings } = fixture()
  const remote = { sessionId: 'private-remote-id', progress: { stage: 'private-task' } }
  const pending = deferred()
  const bridge = dashboard.observeBridge('codex', { submit: () => pending.promise })
  bindings.set('local-child', { product: 'codex', remote, settings: { model: 'gpt-test', permissionMode: 'full' } })
  assert.deepEqual(dashboard.snapshot().children, [{ id: 'local-child', product: 'codex', status: 'idle', model: 'gpt-test' }])
  const promise = bridge.submit(remote, 'private-task')
  assert.equal(dashboard.snapshot().children[0].status, 'running')
  pending.resolve({ stopReason: 'completed' })
  await promise
  assert.equal(dashboard.snapshot().children[0].status, 'idle')
  assert.ok(!JSON.stringify(dashboard.snapshot()).includes('private'))
  bindings.delete('local-child')
  assert.deepEqual(dashboard.snapshot().children, [])
})

test('raw errors are rethrown unchanged but never copied into snapshots; success clears provider error', async () => {
  const { dashboard } = fixture()
  const failure = new Error('private-task API_KEY=private-secret remote=private-id')
  let fail = true
  const bridge = dashboard.observeBridge('codex', { submit() { return fail ? Promise.reject(failure) : Promise.resolve({ stopReason: 'completed' }) } })
  await assert.rejects(bridge.submit({}), (error) => error === failure)
  let data = dashboard.snapshot()
  assert.equal(data.providers[0].status, 'error')
  assert.equal(data.runs[0].status, 'error')
  assert.ok(data.runs[0].error)
  assert.ok(!JSON.stringify(data).includes('private'))
  fail = false
  await bridge.submit({})
  data = dashboard.snapshot()
  assert.equal(data.providers[0].status, 'ready')
  assert.equal(data.runs[1].status, 'error')
})

test('synchronous failures preserve throw behavior and clear running counters', () => {
  const { dashboard } = fixture()
  const failure = new Error('private')
  const bridge = dashboard.observeBridge('codex', { submit() { throw failure } })
  assert.throws(() => bridge.submit({}), (error) => error === failure)
  assert.equal(dashboard.snapshot().providers[0].running, 0)
  assert.equal(dashboard.snapshot().runs[0].status, 'error')
})

test('abort signals, AbortError and cancelled stop reasons classify as cancellation', async () => {
  for (const mode of ['signal', 'error', 'result']) {
    const { dashboard } = fixture()
    const controller = new AbortController()
    if (mode === 'signal') controller.abort()
    const failure = Object.assign(new Error('private-cancel'), { name: mode === 'error' ? 'AbortError' : 'Error' })
    const bridge = dashboard.observeBridge('codex', { submit: () => mode === 'result' ? Promise.resolve({ stopReason: 'cancelled' }) : Promise.reject(failure) })
    try { await bridge.submit({}, 'private-task', controller.signal) } catch (error) { assert.equal(error, failure) }
    assert.equal(dashboard.snapshot().runs[0].status, 'cancelled')
    assert.equal(dashboard.snapshot().providers[0].status, 'ready')
  }
})

test('bounded recent runs do not lose counts for older concurrent submissions', async () => {
  const { dashboard } = fixture({ limit: 2 })
  const pending = [deferred(), deferred(), deferred()]
  let index = 0
  const bridge = dashboard.observeBridge('codex', { submit: () => pending[index++].promise })
  const remote = {}
  const promises = pending.map(() => bridge.submit(remote))
  assert.equal(dashboard.snapshot().providers[0].running, 3)
  assert.deepEqual(dashboard.snapshot().runs.map((r) => r.id), ['run-3', 'run-2'])
  pending[0].resolve({})
  await promises[0]
  assert.equal(dashboard.snapshot().providers[0].running, 2)
  pending[1].resolve({})
  pending[2].resolve({})
  await Promise.all(promises)
  assert.equal(dashboard.snapshot().providers[0].running, 0)
})

test('default history retains only its bounded number of recent records and returns copies', async () => {
  const { dashboard } = fixture()
  const bridge = dashboard.observeBridge('codex', { submit: async () => ({}) })
  for (let i = 0; i < RECENT_RUN_LIMIT + 5; i++) await bridge.submit({})
  const data = dashboard.snapshot()
  assert.equal(data.runs.length, RECENT_RUN_LIMIT)
  data.runs[0].status = 'error'
  assert.equal(dashboard.snapshot().runs[0].status, 'completed')
})

test('optional route uses rc.5 req/res and unregisters on scope disposal', () => {
  const { dashboard } = fixture()
  const registered = route(dashboard)
  const response = exchange(registered.handler)
  assert.equal(response.status, 200)
  assert.equal(response.headers['Cache-Control'], 'no-store')
  assert.deepEqual(JSON.parse(response.body), dashboard.snapshot())
  assert.equal(exchange(registered.handler, { method: 'HEAD' }).body, undefined)
  const post = exchange(registered.handler, { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.Allow, 'GET, HEAD')
  registered.cleanup()
  assert.doesNotThrow(() => registerDashboard({}, dashboard))
})

test('route rejects cross-site requests, nonlocal legacy requests, and non-owner peers', () => {
  const { dashboard } = fixture()
  const { handler } = route(dashboard)
  assert.equal(exchange(handler, { headers: { host: '127.0.0.1:3082', origin: 'https://external.example' } }).status, 403)
  assert.equal(exchange(handler, { headers: { host: '127.0.0.1:3082', 'sec-fetch-site': 'cross-site' } }).status, 403)
  assert.equal(exchange(handler, { socket: { remoteAddress: '10.0.0.4' } }).status, 403)
  assert.equal(exchange(handler, {}, { principal: { kind: 'viewer' } }).status, 403)
  assert.equal(exchange(handler, { socket: {} }, { principal: { kind: 'owner' } }).status, 200)
  assert.equal(exchange(handler, { socket: { remoteAddress: '::ffff:127.0.0.1' } }).status, 200)
  assert.equal(exchange(handler, { socket: { remoteAddress: '::1' } }).status, 200)
  assert.equal(exchange(handler, { headers: { host: '127.0.0.1:3082', origin: 'http://127.0.0.1:3082' } }).status, 200)
})
