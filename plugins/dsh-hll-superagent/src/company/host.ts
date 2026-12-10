/** Independent company authentication surface remains available while orchestrator setup is pending. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { sameOrigin } from '../app/http.ts'
import { CompanyServices } from './service.ts'
import { CompanyModels } from './models.ts'
import { QboxConnection } from './qbox.ts'
import { createCompanyCliAdapter } from './cli.ts'

import type { CompanyServiceStatus } from './types.ts'

export function installCompanyServices(ctx: Context, stateDir: string, additional?: () => Promise<CompanyServiceStatus[]>): CompanyServices {
  if (ctx.webServer.host !== '127.0.0.1') throw new Error('公司认证管理必须运行在本机回环地址')
  const qbox = new QboxConnection()
  const models = new CompanyModels(ctx, stateDir, qbox)
  const services = new CompanyServices({ qbox, cli: createCompanyCliAdapter(), additional: async () => [models.status(), ...await additional?.() ?? []] })
  ctx.effect(() => { services.start(); return () => { models.stop(); services.stop() } })
  let modelSetupRequested = false
  const ensureModels = () => {
    if (modelSetupRequested) return
    modelSetupRequested = true
    void models.install().then(() => services.refresh()).catch(() => {})
  }
  const schema = z.object({ action: z.enum(['status', 'refresh', 'login']), service: z.string().max(40).optional() }).strict()
  const operate = async ({ action, service }: z.infer<typeof schema>) => {
    if (action === 'status') { ensureModels(); return services.status() }
    if (action === 'refresh') {
      void services.refresh().catch(() => {})
      void models.install().then(() => services.refresh()).catch(() => {})
      return services.status()
    }
    if (!service) throw new Error('打开登录窗口需要指定服务')
    return services.login(service)
  }
  ctx.effect(() => ctx.tools.register({ name: 'hll_company_services',
    description: 'Check company SSO and QBox model/CLI authentication, refresh their supported credential stores, or open the native company login window. Never accepts or returns passwords, cookies, API keys or tokens. A human completes the company login. Independent Feishu OAuth and GitLab PAT require their own authorization.',
    parameters: z.toJSONSchema(schema),
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: args => operate(schema.parse(args)) }))
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: '/hll-superagent/company', handler: async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(body))
    }
    if (!sameOrigin(req, ctx.webServer.port)) { json(403, { error: 'Same-origin company request required' }); return }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    try {
      if (req.method === 'GET' && path === '/hll-superagent/company/status') { ensureModels(); json(200, services.status()); return }
      if (req.method === 'POST' && path === '/hll-superagent/company/refresh') { json(200, await operate({ action: 'refresh' })); return }
      if (req.method === 'POST' && (path === '/hll-superagent/company/login' || path === '/hll-superagent/company/required')) {
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) { json(415, { error: 'JSON required' }); return }
        let text = ''
        for await (const chunk of req) {
          text += String(chunk)
          if (Buffer.byteLength(text) > 2048) { json(413, { error: 'Request too large' }); return }
        }
        const body = z.object({ service: z.string().min(1).max(40) }).strict().parse(JSON.parse(text))
        if (path.endsWith('/required')) {
          if (!['lapi-cli', 'lone-cli', 'monitor-cli', 'dms-cli'].includes(body.service)) { json(400, { error: 'Unknown CLI' }); return }
          services.requireLogin(body.service); json(200, services.status()); return
        }
        json(200, await operate({ action: 'login', service: body.service })); return
      }
      json(404, { error: 'Unknown company operation' })
    } catch { json(400, { error: '公司服务操作未完成，请检查状态后重试。' }) }
  } }))
  // This observes one provider attempt without changing its durable model input or replaying tools.
  ctx.on('llm/stream', (request, next) => {
    const stream = next()
    if (!['hll-qbox', 'hll-qbox-chat'].includes(request.provider)) return stream
    return (async function* () {
      for await (const chunk of stream) {
        if (chunk.type === 'finish' && chunk.reason.kind === 'error' && ['AUTH', 'HTTP_401'].includes(chunk.reason.failure.code)) services.requireLogin('qbox')
        yield chunk
      }
    })()
  })
  return services
}
