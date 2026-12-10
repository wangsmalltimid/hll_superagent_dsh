import { readFile, writeFile, stat, access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { interactiveLoginScript, nativeSsoLogin } from '../src/company/terminal-login.ts'

describe('native HLL SSO terminal login', () => {
  it('quotes program paths and invokes only the official interactive login, without requesting tokens', () => {
    const script = interactiveLoginScript("/Applications/company's cli/hll-sso.cjs", 'prd', '/test/result', '/usr/local/bin/node')
    expect(script).toContain("company'\\''s")
    expect(script).toContain("--json --env 'prd' login --force")
    expect(script).not.toContain('token get')
    expect(script).not.toContain('--password-stdin')
    expect(script).toContain('unset HLL_SSO_VERBOSE')
    expect(() => interactiveLoginScript('/cli', 'prd; rm -rf /', '/result')).toThrow('Unsupported')
  })
  it('uses a private script, reads only exit status and removes owned temporary files', async () => {
    let directory = ''
    const success = await nativeSsoLogin('/test/hll-sso.cjs', 'prd', { platform: 'darwin', launch: async script => {
      directory = dirname(script)
      expect((await stat(script)).mode & 0o777).toBe(0o700)
      const content = await readFile(script, 'utf8')
      expect(content).toContain('密码不会显示')
      await writeFile(join(directory, 'result'), '0\n')
    } })
    expect(success).toBe(true)
    await expect(access(directory)).rejects.toThrow()
  })
  it('does not convert nonzero native exits into successful authentication', async () => {
    expect(await nativeSsoLogin('/test/cli', 'pre', { platform: 'darwin', launch: async script => {
      await writeFile(join(dirname(script), 'result'), '130')
    } })).toBe(false)
  })
  it('does not launch after cancellation and supports cancellation while waiting', async () => {
    const stopped = new AbortController(); stopped.abort(); const launch = vi.fn()
    expect(await nativeSsoLogin('/test/cli', 'prd', { platform: 'darwin', signal: stopped.signal, launch })).toBe(false)
    expect(launch).not.toHaveBeenCalled()
    const controller = new AbortController()
    expect(await nativeSsoLogin('/test/cli', 'prd', { platform: 'darwin', signal: controller.signal,
      launch: async () => { controller.abort() } })).toBe(false)
  })
  it('rejects unsupported platforms and removes scripts after a launch error', async () => {
    const launch = vi.fn(); let directory = ''
    await expect(nativeSsoLogin('/test/cli', 'prd', { platform: 'linux', launch })).rejects.toThrow('macOS')
    expect(launch).not.toHaveBeenCalled()
    await expect(nativeSsoLogin('/test/cli', 'prd', { platform: 'darwin', launch: async script => {
      directory = dirname(script); throw new Error('window launch failed')
    } })).rejects.toThrow('window launch failed')
    await expect(access(directory)).rejects.toThrow()
  })
  it('bounds waiting for an unfinished window', async () => {
    expect(await nativeSsoLogin('/test/cli', 'prd', { platform: 'darwin', timeoutMs: 0, launch: async () => {} })).toBe(false)
  })
})
