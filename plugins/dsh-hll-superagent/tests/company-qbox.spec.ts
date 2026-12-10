import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QboxConnection, loopbackUrl } from '../src/company/qbox.ts';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async (file: string) => {
    if (!files.has(String(file))) throw new Error('PRIVATE_FILE_ERROR');
    return files.get(String(file));
  }),
}));
const CONFIG = '/fake/qbox-api/config.json';
const KEY = '/fake/qbox-api/key';
const SESSION = 'http://127.0.0.1:39217/v1/session';
const RAW_CREDENTIAL = 'PRIVATE_HLL_IDENTIFIER';
const LOCAL_KEY = 'PRIVATE_LOCAL_API_KEY';
function configure(overrides: Record<string, unknown> = {}) {
  files.set(CONFIG, JSON.stringify({ port: 43210, keyFile: KEY, appPath: '/Applications/QBox.app', sessionUrl: SESSION, ...overrides }));
  files.set(KEY, LOCAL_KEY);
}
function fixture(health: Record<string, unknown> = { service: 'qbox-api', session: { state: 'active' } }, session: Record<string, unknown> = { hllIdentifier: RAW_CREDENTIAL }) {
  const request = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith('/health')) return Response.json(health);
    if (url === SESSION) return Response.json(session);
    if (url.endsWith('/admin/refresh')) return Response.json({ ok: true });
    throw new Error('Unexpected request');
  });
  const execute = vi.fn(async (_program: string, _args: string[]) => undefined);
  const connection = new QboxConnection(CONFIG, request, execute);
  return { connection, request, execute };
}

beforeEach(() => { files.clear(); configure(); });

describe('QBox local authentication connection', () => {
  it.each(['http://127.0.0.1:1234/v1/session', 'http://localhost:1234/v1/session', 'http://[::1]:1234/v1/session'])('accepts loopback URL %s', url => {
    expect(loopbackUrl(url).protocol).toBe('http:');
  });

  it.each([
    'https://127.0.0.1/session', 'http://192.168.1.1/session', 'http://169.254.169.254/latest/meta-data',
    'http://example.com/session', 'http://127.0.0.1.example.com/session', 'http://user:secret@localhost/session',
    'file:///private/key', 'http://[::ffff:c000:201]/session',
  ])('rejects non-loopback or credential-bearing URL %s', url => {
    expect(() => loopbackUrl(url)).toThrow();
  });

  it('validates configured session URL before issuing requests or reading its key', async () => {
    configure({ sessionUrl: 'https://external.example/session' });
    const { connection, request } = fixture();
    expect(await connection.status()).toMatchObject({ state: 'missing' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([0, 65536, 12.5, '43210'])('rejects invalid gateway port %s', async port => {
    configure({ port });
    const { connection, request } = fixture();
    expect(await connection.status()).toMatchObject({ state: 'missing' });
    expect(request).not.toHaveBeenCalled();
  });

  it('does not treat health cached state alone as a valid company login', async () => {
    const { connection, request } = fixture({ service: 'qbox-api', session: { state: 'cached' } }, {});
    const status = await connection.status();
    expect(status.state).toBe('login_required');
    expect(request.mock.calls.map(call => String(call[0]))).toEqual(['http://127.0.0.1:43210/health', SESSION]);
  });

  it('does not advertise ready when a current session explicitly requires login', async () => {
    const { connection } = fixture({ service: 'qbox-api', session: { state: 'cached' } }, { hllIdentifier: RAW_CREDENTIAL, loginRequired: true });
    expect(await connection.status()).toMatchObject({ state: 'login_required' });
  });

  it('does not advertise ready when current session retrieval is refused', async () => {
    const { connection, request } = fixture({ service: 'qbox-api', session: { state: 'cached' } });
    request.mockImplementation(async input => String(input).endsWith('/health')
      ? Response.json({ service: 'qbox-api', session: { state: 'cached' } })
      : new Response('PRIVATE_RESPONSE', { status: 403 }));
    const status = await connection.status();
    expect(status.state).not.toBe('ready');
    expect(JSON.stringify(status)).not.toContain('PRIVATE_RESPONSE');
  });

  it('allows readable QBox login while clearly reserving model request validation for the gateway', async () => {
    const { connection } = fixture({ service: 'qbox-api', session: { state: 'cached' } });
    const status = await connection.status();
    expect(status.state).toBe('ready');
    expect(status.detail).toContain('请求时验证');
    expect(JSON.stringify(status)).not.toMatch(/PRIVATE_|hllIdentifier|Bearer/);
  });

  it('uses redirect refusal and a bounded abort signal on every request', async () => {
    const { connection, request } = fixture();
    await connection.refresh();
    expect(request.mock.calls.length).toBeGreaterThan(2);
    for (const [, init] of request.mock.calls) {
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('does not follow a returned redirect or expose redirect location', async () => {
    const { connection, request } = fixture();
    request.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://external.example/?token=PRIVATE_REDIRECT' } }));
    const status = await connection.status();
    expect(status.state).toBe('error');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(JSON.stringify(status)).not.toMatch(/external\.example|PRIVATE_REDIRECT/);
  });

  it('sends the local API key only to the local admin refresh endpoint', async () => {
    const { connection, request } = fixture();
    const status = await connection.refresh();
    const admin = request.mock.calls.filter(call => String(call[0]).endsWith('/admin/refresh'));
    expect(admin).toHaveLength(1);
    expect(admin[0]?.[0]).toBe('http://127.0.0.1:43210/admin/refresh');
    expect(admin[0]?.[1]).toMatchObject({ method: 'POST', headers: { authorization: `Bearer ${LOCAL_KEY}` } });
    for (const [url, init] of request.mock.calls) {
      if (!String(url).endsWith('/admin/refresh')) expect(init?.headers).toBeUndefined();
    }
    expect(JSON.stringify(status)).not.toMatch(/PRIVATE_|hllIdentifier|Bearer/);
  });

  it('can retry after a timeout without keeping a rejected request cached', async () => {
    const { connection, request } = fixture();
    request.mockRejectedValueOnce(new DOMException('PRIVATE_TIMEOUT', 'TimeoutError'));
    expect(await connection.status()).toMatchObject({ state: 'error' });
    expect(await connection.status()).toMatchObject({ state: 'ready' });
  });

  it('rejects malformed API keys without sending them to an admin request', async () => {
    files.set(KEY, 'PRIVATE_KEY\nINJECTED_HEADER');
    const { connection, request } = fixture();
    const status = await connection.refresh();
    expect(status.state).toBe('login_required');
    expect(request.mock.calls.some(call => String(call[0]).endsWith('/admin/refresh'))).toBe(false);
    expect(JSON.stringify(status)).not.toMatch(/PRIVATE_KEY|INJECTED_HEADER/);
  });

  it('refuses an unrelated local service before asking it for a company session', async () => {
    const { connection, request } = fixture({ service: 'unrelated-local-app' });
    expect(await connection.status()).toMatchObject({ state: 'error' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
