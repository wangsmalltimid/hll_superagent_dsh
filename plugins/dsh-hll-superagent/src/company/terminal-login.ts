/** Opens the official interactive CLI in a dedicated native Terminal window, never relaying its input or output. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

const execute = promisify(execFile)
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
export function interactiveLoginScript(file: string, env: string, marker: string, node = process.execPath): string {
  if (!['stg', 'pre', 'prd'].includes(env)) throw new Error('Unsupported SSO environment')
  return `#!/bin/sh\n# Company SSO login: credentials are entered only into the official CLI.\nunset HLL_SSO_VERBOSE\nprintf '\\033]0;HLL SSO 登录 [${env}]\\007'\nprintf '%s\\n' '请在此窗口完成公司 SSO 登录。密码不会显示，也不会发送到 DSH。' '取消请按 Control+C。'\nfinish() { code=$?; trap - EXIT; printf '%s\\n' "$code" > ${quote(`${marker}.tmp`)}; mv ${quote(`${marker}.tmp`)} ${quote(marker)}; }\ntrap finish EXIT\ntrap 'exit 130' INT\ntrap 'exit 143' TERM HUP\n${quote(node)} ${quote(file)} --json --env ${quote(env)} login --force\ncode=$?\nprintf '\\n%s\\n' '登录命令已结束。回到公司服务页面可查看验证结果。'\nexit "$code"\n`
}
export interface TerminalLoginOptions {
  signal?: AbortSignal
  timeoutMs?: number
  platform?: string
  launch?: (script: string) => Promise<void>
}
export async function nativeSsoLogin(file: string, env: string, options: TerminalLoginOptions = {}): Promise<boolean> {
  if ((options.platform ?? process.platform) !== 'darwin') throw new Error('Interactive SSO login requires the macOS native terminal')
  if (options.signal?.aborted) return false
  const dir = await mkdtemp(join(tmpdir(), 'dsh-hll-sso-login-'))
  const script = join(dir, '公司SSO登录.command')
  const marker = join(dir, 'result')
  const timeoutMs = options.timeoutMs ?? 300_000
  try {
    await writeFile(script, interactiveLoginScript(file, env, marker), { mode: 0o700 })
    if (options.signal?.aborted) return false
    const launch = options.launch ?? (async path => {
      await execute('/usr/bin/open', ['-a', 'Terminal', path], { timeout: 10_000, signal: options.signal })
    })
    await launch(script)
    const deadline = Date.now() + timeoutMs
    while (!options.signal?.aborted && Date.now() < deadline) {
      try {
        const status = (await readFile(marker, 'utf8')).trim()
        if (/^\d{1,3}$/.test(status)) return status === '0'
        return false
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
      }
      await new Promise<void>(done => {
        const timer = setTimeout(finish, 500)
        function finish() { clearTimeout(timer); options.signal?.removeEventListener('abort', finish); done() }
        options.signal?.addEventListener('abort', finish, { once: true })
        if (options.signal?.aborted) finish()
      })
    }
    return false
  } finally {
    // Delete only the exact temporary directory created above; never user terminal files.
    if (dirname(resolve(script)) === resolve(dir) && dirname(resolve(marker)) === resolve(dir)
      && dirname(resolve(dir)) === resolve(tmpdir()) && dir.startsWith(join(tmpdir(), 'dsh-hll-sso-login-')))
      await rm(dir, { recursive: true, force: true })
  }
}
