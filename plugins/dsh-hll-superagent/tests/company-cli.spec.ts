import { describe, expect, it, vi } from 'vitest';
import { createCompanyCliAdapter, type CompanyCliCommandResult, type CompanyCliId } from '../src/company/cli.js';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFile: execFileMock,
}));

function fixture(stdout = '{"ok":true,"data":{"status":"logged-in"}}', exitCode = 0) {
  const run = vi.fn(async (_file: string, _args: readonly string[], _timeoutMs: number): Promise<CompanyCliCommandResult> => ({ stdout, stderr: 'SECRET_STDERR', exitCode }));
  const executable = vi.fn(async (path: string) => path.startsWith('/test-home/.npm-global/'));
  const interactiveLogin = vi.fn(async () => false);
  return { run, executable, interactiveLogin, adapter: createCompanyCliAdapter({ home: '/test-home', path: '/bot-wrapper:/bin', run, executable, interactiveLogin }) };
}

describe('company CLI authentication adapters', () => {
  it('discovers actual installations and never selects a PATH bot wrapper for Feishu', async () => {
    const { adapter } = fixture();
    const discovered = await adapter.discover();
    expect(discovered.find((cli) => cli.id === 'lark-cli')?.path).toBe('/test-home/.npm-global/lib/node_modules/@larksuite/cli/bin/lark-cli');
    expect(discovered.filter((cli) => cli.sharedGroup === 'cli-auth-sdk').map((cli) => cli.id)).toEqual(['lapi-cli', 'monitor-cli']);
  });

  it('reports missing real Feishu binary even if a bot wrapper exists', async () => {
    const run = vi.fn();
    const adapter = createCompanyCliAdapter({ home: '/test-home', path: '/bot-wrapper', executable: async (path) => path === '/bot-wrapper/lark-cli', run });
    expect(await adapter.status('lark-cli')).toMatchObject({ status: 'unsupported', available: false });
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['lapi-cli', 'lone-cli', 'dms-cli'] as CompanyCliId[])('consumes %s status without returning account or credential fields', async (id) => {
    const { adapter, run } = fixture('{"ok":true,"data":{"status":"logged-in","token":"SECRET_TOKEN","username":"PRIVATE_ACCOUNT","cookie":"SECRET_COOKIE"}}');
    const result = await adapter.status(id, 'cn-stg');
    expect(result).toMatchObject({ status: 'authenticated', verification: 'cli-reported' });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|PRIVATE_ACCOUNT|cookie|token/);
    expect(run.mock.calls[0]).toEqual([expect.any(String), ['auth', 'status', '--env', 'cn-stg'], 20_000]);
  });

  it('recognizes Monitor line status without exposing other lines', async () => {
    const { adapter } = fixture('environment: cn-prd\ntoken: SECRET\nstatus:      logged in\nuser: PRIVATE_ACCOUNT\n');
    expect(await adapter.status('monitor-cli')).toMatchObject({ status: 'authenticated' });
  });

  it('does not misinterpret unauthenticated state or text containing logged-in', async () => {
    const { adapter } = fixture('{"data":{"status":"not-configured","hint":"previously logged-in"}}');
    expect(await adapter.status('dms-cli')).toMatchObject({ status: 'unauthenticated' });
  });

  it('background refresh only checks status and never launches login', async () => {
    const { adapter, run } = fixture('{"data":{"status":"expired"}}');
    expect(await adapter.refresh('lapi-cli', 'sg-prd')).toMatchObject({ status: 'unauthenticated' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1]).toEqual(['auth', 'status', '--env', 'sg-prd']);
  });

  it('opens SDK native browser login only explicitly, then rechecks status', async () => {
    const { adapter, run } = fixture();
    expect(await adapter.openLogin('lapi-cli', 'cn-pre')).toMatchObject({ status: 'authenticated' });
    expect(run.mock.calls.map((call) => call[1])).toEqual([
      ['auth', 'login', '--env', 'cn-pre'], ['auth', 'status', '--env', 'cn-pre'],
    ]);
  });

  it('rejects arbitrary environment arguments and unknown CLI ids before spawning', async () => {
    const { adapter, run } = fixture();
    expect(await adapter.status('lapi-cli', '--verbose')).toMatchObject({ status: 'error' });
    expect(await adapter.status('not-a-cli' as CompanyCliId)).toMatchObject({ status: 'unsupported' });
    expect(run).not.toHaveBeenCalled();
  });

  it('validates HLL SSO without invoking token get or refresh or prompting for passwords', async () => {
    const { adapter, run } = fixture('{"ok":true,"valid":false}', 3);
    expect(await adapter.refresh('hll-sso', 'cn-pre')).toMatchObject({ status: 'unauthenticated' });
    expect(run.mock.calls[0]?.[1]).toEqual(['--json', '--env', 'pre', 'token', 'validate']);
    expect(await adapter.status('hll-sso', 'sg-prd')).toMatchObject({ status: 'unsupported' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('opens the native HLL SSO terminal and verifies its cache after completion', async () => {
    const { adapter, run, interactiveLogin } = fixture('{"ok":true,"valid":true}');
    interactiveLogin.mockResolvedValueOnce(true);
    expect(await adapter.openLogin('hll-sso', 'cn-pre')).toMatchObject({ status: 'authenticated' });
    expect(interactiveLogin).toHaveBeenCalledWith(expect.stringContaining('/sso-cli/dist/hll-sso.cjs'), 'pre', expect.any(AbortSignal));
    expect(run.mock.calls.map(call => call[1])).toEqual([['--json', '--env', 'pre', 'token', 'validate']]);
  });

  it('does not mark a completed SSO window as logged in when cache validation fails', async () => {
    const { adapter, interactiveLogin } = fixture('{"ok":true,"valid":false}', 3);
    interactiveLogin.mockResolvedValueOnce(true);
    expect(await adapter.openLogin('hll-sso')).toMatchObject({ status: 'unauthenticated' });
  });

  it('permits retry after native SSO cancellation and never exposes window errors', async () => {
    const { adapter, run, interactiveLogin } = fixture('{"ok":true,"valid":true}');
    expect(await adapter.openLogin('hll-sso')).toMatchObject({ status: 'unauthenticated' });
    expect(run).not.toHaveBeenCalled();
    interactiveLogin.mockRejectedValueOnce(new Error('PRIVATE_PASSWORD'));
    expect(JSON.stringify(await adapter.openLogin('hll-sso'))).not.toContain('PRIVATE_PASSWORD');
    interactiveLogin.mockResolvedValueOnce(true);
    expect(await adapter.openLogin('hll-sso')).toMatchObject({ status: 'authenticated' });
  });

  it('does not treat a working Feishu bot as authenticated user identity', async () => {
    const { adapter } = fixture('{"identity":"bot","identities":{"bot":{"status":"authenticated"},"user":{"status":"not-configured"}}}');
    expect(await adapter.status('lark-cli')).toMatchObject({ status: 'unauthenticated' });
  });

  it('verifies the actual Feishu user and permits native silent refresh for needs_refresh', async () => {
    const { adapter, run } = fixture(JSON.stringify({ identity: 'bot', verified: true, identities: {
      bot: { available: true, verified: true },
      user: { available: true, verified: true, tokenStatus: 'needs_refresh', accessToken: 'SECRET_USER_TOKEN' },
    } }));
    const status = await adapter.refresh('lark-cli');
    expect(status).toMatchObject({ status: 'authenticated', verification: 'cli-reported' });
    expect(run.mock.calls[0]).toEqual([expect.stringContaining('/@larksuite/cli/bin/lark-cli'), ['auth', 'status', '--json', '--verify'], 20_000]);
    expect(JSON.stringify(status)).not.toContain('SECRET_USER_TOKEN');
  });

  it.each(['verify_failed', 'expired', 'unavailable'])('does not let bot readiness hide user %s', async status => {
    const { adapter } = fixture(JSON.stringify({ verified: true, identity: 'bot', identities: {
      bot: { available: true, verified: true, status: 'authenticated' },
      user: { available: true, verified: false, status, tokenStatus: status },
    } }));
    expect(await adapter.status('lark-cli')).toMatchObject({ status: 'unauthenticated' });
  });

  it.each([{ available: false, verified: true }, { available: true, verified: false }, { status: 'expired', available: true, verified: true }])('requires consistent user verification fields: %j', async user => {
    const { adapter } = fixture(JSON.stringify({ identities: { bot: { status: 'authenticated' }, user } }));
    expect(await adapter.status('lark-cli')).toMatchObject({ status: 'unauthenticated' });
  });

  it('does not present local Feishu cached readiness as successful online user verification', async () => {
    const { adapter } = fixture('{"identities":{"bot":{"verified":true},"user":{"status":"authenticated","tokenStatus":"valid"}}}');
    expect(await adapter.status('lark-cli')).toMatchObject({ status: 'unknown' });
  });

  it('never returns process output, callback secrets or raw thrown errors on failure', async () => {
    const { adapter, run } = fixture('https://sso.example/callback?token=SECRET_TOKEN', 1);
    const result = await adapter.openLogin('lone-cli');
    expect(result).toMatchObject({ status: 'error', exitCode: 1 });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|sso\.example/);
    run.mockRejectedValueOnce(new Error('SECRET_EXCEPTION'));
    expect(JSON.stringify(await adapter.status('dms-cli'))).not.toContain('SECRET_EXCEPTION');
  });

  it.each(['stop', 'external'] as const)('aborts default native CLI work on %s cancellation without exposing process diagnostics', async mode => {
    let signal: AbortSignal | undefined;
    const end = vi.fn();
    execFileMock.mockImplementationOnce((_file: string, _args: string[], options: { signal: AbortSignal }, callback: (error: Error & { code: string }, stdout: string, stderr: string) => void) => {
      signal = options.signal;
      signal.addEventListener('abort', () => callback(Object.assign(new Error('SECRET_ABORT'), { code: 'ABORT_ERR' }), '', 'SECRET_STDERR'), { once: true });
      return { stdin: { end } };
    });
    const external = new AbortController();
    const adapter = createCompanyCliAdapter({ home: '/test-home', path: '', executable: async () => true, signal: external.signal });
    const pending = adapter.openLogin('lapi-cli');
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(end).toHaveBeenCalledTimes(1);
    if (mode === 'stop') adapter.stop(); else external.abort();
    expect(signal?.aborted).toBe(true);
    const status = await pending;
    expect(status.status).toBe('error');
    expect(JSON.stringify(status)).not.toMatch(/SECRET/);
    adapter.stop();
  });

  it('keeps unsupported QBox/JAF authentication commands from running', async () => {
    const { adapter, run } = fixture();
    expect(await adapter.status('qbox-cli')).toMatchObject({ status: 'unsupported' });
    expect(await adapter.openLogin('jaf-cli')).toMatchObject({ status: 'unsupported' });
    expect(run).not.toHaveBeenCalled();
  });
});
