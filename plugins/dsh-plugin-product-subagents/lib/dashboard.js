export const STATUS_PATH = '/product-subagents/api/status'
export const RECENT_RUN_LIMIT = 100

const labels = { 'claude-code': 'Claude Code', codex: 'Codex', acp: 'ACP' }

/** Observe only submission metadata. Never retain tasks, outputs or remote ids. */
export function createDashboard({ providers, availability, bindings, now = () => new Date(), limit = RECENT_RUN_LIMIT }) {
  const runs = []
  const running = new Map()
  const latest = new Map()
  const remotes = new WeakMap()
  const capacity = Math.max(1, Math.min(1000, Math.floor(Number(limit) || RECENT_RUN_LIMIT)))
  let sequence = 0
  const timestamp = () => now().toISOString()

  function observeBridge(product, bridge) {
    const submit = bridge.submit
    // Preserve the bridge object and its method receiver: recovered bindings and
    // one-shot providers must all pass through this same observation point.
    bridge.submit = function (...args) {
      const [remote, , signal] = args
      const record = { id: `run-${++sequence}`, product, status: 'running', startedAt: timestamp(), finishedAt: null }
      runs.unshift(record)
      runs.length = Math.min(runs.length, capacity)
      running.set(product, (running.get(product) || 0) + 1)
      const state = { running: (remotes.get(remote)?.running || 0) + 1, status: 'running' }
      remotes.set(remote, state)
      const settle = (status) => {
        record.status = status
        record.finishedAt = timestamp()
        if (status === 'error') record.error = 'Product submission failed. Check the product CLI or session logs.'
        running.set(product, Math.max(0, (running.get(product) || 0) - 1))
        latest.set(product, status)
        const current = remotes.get(remote)
        current.running = Math.max(0, current.running - 1)
        current.status = status
      }
      let submitted
      try {
        submitted = Reflect.apply(submit, this, args)
      } catch (error) {
        settle(signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'error')
        throw error
      }
      return Promise.resolve(submitted).then((output) => {
        const reason = output?.stopReason
        settle(signal?.aborted || reason === 'cancelled' || reason === 'aborted' || reason === 'interrupted'
          ? 'cancelled' : reason === 'error' || reason === 'failed' ? 'error' : 'completed')
        return output
      }, (error) => {
        settle(signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'error')
        throw error
      })
    }
    return bridge
  }

  function snapshot() {
    return {
      updatedAt: timestamp(),
      providers: Object.entries(providers).map(([id, def]) => {
        const detected = availability[id] || {}
        const registered = detected.registered === true
        const count = running.get(id) || 0
        const auth = { ok: detected.auth?.ok === true, note: typeof detected.auth?.note === 'string' ? detected.auth.note : 'Authentication status unavailable.' }
        const status = !registered ? 'missing' : count > 0 ? 'running' : latest.get(id) === 'error' ? 'error' : !auth.ok ? 'warning' : 'ready'
        const reason = status === 'missing' ? 'Command not found on PATH.'
          : status === 'running' ? 'Product submissions are running.'
            : status === 'error' ? 'The latest submission failed.'
              : status === 'warning' ? 'Command available; login may be required.' : 'Command available.'
        return { id, label: labels[id] || id, command: def.command, registered, status, reason, auth, running: count }
      }),
      children: Array.from(bindings, ([id, binding]) => {
        const remote = remotes.get(binding.remote)
        return { id, product: binding.product, status: remote?.running > 0 ? 'running' : remote?.status === 'error' ? 'error' : 'idle', model: binding.settings?.model || 'inherit' }
      }),
      runs: runs.map((record) => ({ ...record })),
    }
  }

  return { observeBridge, snapshot }
}

/** rc.5 supplies req/res only; newer hosts may also admit an owner Peer. */
function admitsRequest(req, peer) {
  const kind = peer?.principal?.kind
  const address = req.socket?.remoteAddress?.replace(/^::ffff:/, '')
  if (kind !== undefined ? kind !== 'owner' : !(address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address || ''))) return false
  const host = req.headers?.host
  if (typeof host !== 'string' || !host) return false
  if (req.headers?.['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin ?? req.headers.referer
  if (origin === undefined) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** Scoped injection keeps the dashboard optional in CLI-only compositions. */
export function registerDashboard(ctx, dashboard) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: STATUS_PATH,
      handler(req, res, peer) {
        const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
        if (!admitsRequest(req, peer)) {
          res.writeHead(403, headers)
          res.end(JSON.stringify({ error: 'Access denied' }))
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { ...headers, Allow: 'GET, HEAD' })
          res.end(JSON.stringify({ error: 'Method not allowed' }))
          return
        }
        res.writeHead(200, headers)
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify(dashboard.snapshot()))
      },
    }))
  })
}
