import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticationFailed, relay } from '../src/company/runner.ts';

const spawn = vi.hoisted(() => vi.fn<(...args: unknown[]) => unknown>());
vi.mock('node:child_process', () => ({ spawn: (...args: unknown[]) => spawn(...args) }));
function childProcess() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
  return child;
}
function finish(child: ReturnType<typeof childProcess>, code: number | null, signal: NodeJS.Signals | null = null) {
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
}

let request: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  spawn.mockReset();
  request = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', request);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('confirmed authentication failure classification', () => {
  it.each([
    'HTTP 401 Unauthorized', 'request failed: unauthenticated', 'not logged in', 'token_expired', 'token invalid',
    '公司登录已失效', '登录过期', '未登录',
    '{"error":{"code":401}}', '{"error":{"type":"authentication"}}',
    '{"error":{"type":"authorization","subtype":"token_expired"}}',
  ])('recognizes explicit authentication diagnostic %s', text => {
    expect(authenticationFailed(text)).toBe(true);
  });

  it.each([
    'HTTP 403 forbidden', 'HTTP 429 quota exceeded', 'HTTP 502 upstream failed', 'ECONNRESET', 'ETIMEDOUT',
    'permission denied', 'missing scope', 'invalid query parameter', 'null', '',
    '{"error":{"type":"authorization","subtype":"missing_scope","code":403}}',
    '{"error":{"type":"network","code":503}}',
  ])('does not turn permission, quota or network diagnostic into a login prompt: %s', text => {
    expect(authenticationFailed(text)).toBe(false);
  });
});

describe('worker CLI relay boundaries', () => {
  it.each([
    [], ['http://127.0.0.1:3082'], ['http://127.0.0.1:3082', 'lapi-cli'],
    ['http://127.0.0.1:3082', 'unknown-cli', '/bin/echo'],
    ['https://127.0.0.1:3082', 'lapi-cli', '/bin/echo'],
    ['http://localhost:3082', 'lapi-cli', '/bin/echo'],
    ['http://remote.example:3082', 'lapi-cli', '/bin/echo'],
    ['http://127.0.0.1.remote.example:3082', 'lapi-cli', '/bin/echo'],
    ['http://user:PRIVATE_PASSWORD@127.0.0.1:3082', 'lapi-cli', '/bin/echo'],
  ].map(args => [args]))('refuses invalid relay arguments before spawning: %j', async args => {
    expect(await relay(args)).toBe(2);
    expect(spawn).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('handles a malformed origin as rejected input without throwing or spawning', async () => {
    await expect(relay(['not a URL', 'lapi-cli', '/bin/echo'])).resolves.toBe(2);
    expect(spawn).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('preserves argument boundaries without a shell and never replays a failing operation', async () => {
    const child = childProcess();
    spawn.mockReturnValue(child);
    const args = ['route', 'update', '--name', 'spaces and $(PRIVATE_COMMAND)', '--body', '{"x":"a;b"}'];
    const running = relay(['http://127.0.0.1:3082', 'lapi-cli', '/company/bin/lapi-cli', ...args]);
    expect(spawn).toHaveBeenCalledWith('/company/bin/lapi-cli', args, expect.objectContaining({ stdio: ['inherit', 'pipe', 'pipe'] }));
    expect(spawn.mock.calls[0]?.[2]).not.toHaveProperty('shell');
    child.stderr.write('HTTP 401 PRIVATE_COOKIE=_hll_identifier=PRIVATE_TOKEN');
    finish(child, 7);
    expect(await running).toBe(7);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0]!;
    expect(String(url)).toBe('http://127.0.0.1:3082/hll-superagent/company/required');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'x-hll-superagent-request': '1', 'content-type': 'application/json' } });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({ service: 'lapi-cli' });
    expect(JSON.stringify(request.mock.calls)).not.toContain('PRIVATE_');
  });

  it('includes trailing authentication output delivered after process exit but before stdio closes', async () => {
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'lapi-cli', '/company/bin/lapi-cli']);
    child.emit('exit', 1, null);
    child.stderr.write('HTTP 401 late diagnostic');
    child.emit('close', 1, null);
    expect(await running).toBe(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not notify on a successful operation even when output mentions a prior 401', async () => {
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'monitor-cli', '/company/bin/monitor-cli', 'query']);
    child.stdout.write('Previous attempt was HTTP 401; recovered');
    finish(child, 0);
    expect(await running).toBe(0);
    expect(request).not.toHaveBeenCalled();
  });

  it('does not notify or replay on permission denied', async () => {
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'dms-cli', '/company/bin/dms-cli', 'query']);
    child.stderr.write('{"error":{"type":"authorization","subtype":"missing_scope","code":403}}');
    finish(child, 1);
    expect(await running).toBe(1);
    expect(request).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('keeps the original operation exit code if the local status notification fails', async () => {
    request.mockRejectedValueOnce(new Error('status API unavailable'));
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'lone-cli', '/company/bin/lone-cli', 'deploy']);
    child.stderr.write('token expired');
    finish(child, 3);
    expect(await running).toBe(3);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('forwards termination and removes process listeners after completion', async () => {
    const before = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'lapi-cli', '/company/bin/lapi-cli']);
    const relayListener = process.listeners('SIGTERM').at(-1)!;
    relayListener('SIGTERM');
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    finish(child, null, 'SIGTERM');
    expect(await running).toBe(143);
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
    expect(request).not.toHaveBeenCalled();
  });

  it('cleans listeners and reports unavailable program without exposing process errors', async () => {
    const before = process.listenerCount('SIGTERM');
    const child = childProcess(); spawn.mockReturnValue(child);
    const running = relay(['http://127.0.0.1:3082', 'lapi-cli', '/missing/program']);
    child.emit('error', new Error('PRIVATE_PROCESS_ERROR'));
    expect(await running).toBe(127);
    expect(process.listenerCount('SIGTERM')).toBe(before);
    expect(request).not.toHaveBeenCalled();
  });
});
