/** Main plugin entry: mounts the Runtime and provides its restart callback for deployment account changes. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { Runtime } from './app/runtime.ts'
import { installCompanyServices } from './company/host.ts'
import { Config, machineOf, type DeploymentConfig } from './deployment.ts'

export const name = 'dsh-hll-superagent'
export const inject = ['agents', 'sessionController', 'sessionPersistence', 'workspaceRegistry', 'permissionPresets', 'tools', 'systemPrompt', 'skills', 'webServer', 'llm', 'subprocess']
export { Config }
export async function apply(ctx: Context, config: DeploymentConfig): Promise<void> {
  const machine = machineOf(config)
  // The management panel provides its own settings UI, so disable DSH's auto-generated settings page.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // Volatile limits update in place without a restart; account changes restart dsh-hll-superagent. DSH's settings service stops
  // serving this entry while dsh-hll-superagent restarts and rereads it only on a configuration write, so trigger `describe()`
  // after restart to keep open configuration forms editable without a page reload.
  // TODO: drop the read once DSH's settings service rereads an entry whose plugin becomes active again.
  const restart = (): void => {
    ctx.fiber.restart().then(() => { ctx.get('settings')?.describe() }).catch((error: unknown) => { ctx.logger.error('dsh-hll-superagent restart failed: %s', String(error)) })
  }
  let activeRuntime: Runtime | undefined
  const company = installCompanyServices(ctx, machine.stateDir, async () => {
    const app = activeRuntime
    if (!app?.configured() || !app.deployment.gitlab) return []
    try {
      await app.commands.run(app.deployment.gitlab.cli, ['api', 'user'])
      return [{ id: 'gitlab', label: '公司 GitLab', state: 'ready', detail: '已在线验证 GitLab 账号。此连接使用独立 GitLab 凭据，SSO 登录不会替换它。' }]
    } catch (error) {
      const expired = error instanceof Error && /HTTP 401|Unauthorized|invalid.token/i.test(error.message)
      return [{ id: 'gitlab', label: '公司 GitLab', state: expired ? 'login_required' : 'error', detail: expired
        ? 'GitLab 凭据已失效，请通过 glab auth login 更新公司 GitLab 凭据；它不与公司 SSO 缓存互通。'
        : 'GitLab 在线检查失败，请确认公司网络连接和 glab 配置。' }]
    }
  })
  const runtime = activeRuntime = new Runtime(ctx, machine, restart, (program, error) => {
    const id = program.split('/').at(-1) ?? program
    if (['lapi-cli', 'lone-cli', 'monitor-cli', 'dms-cli'].includes(id)
      && /HTTP 401|not logged in|unauthenticated|token[_ -]expired|登录(?:已?失效|已?过期)|未登录/i.test(error.message)) company.requireLogin(id)
  })
  ctx.effect(() => async () => { await runtime.stop() })
  await runtime.ready
  ctx.logger.info(runtime.configured() ? 'dsh-hll-superagent ready; the Superagent sidebar entry opens the management panel' : `dsh-hll-superagent is waiting for setup: ${runtime.setupProblem?.detail ?? ''}`)
}
export type { Deployment, DeploymentConfig } from './deployment.ts'
export * from './core/index.ts'
