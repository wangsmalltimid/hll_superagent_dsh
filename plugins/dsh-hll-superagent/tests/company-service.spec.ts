import { describe, expect, it, vi } from 'vitest';
import { CompanyServices } from '../src/company/service.ts';
import type { CompanyCliId, CompanyCliInfo, CompanyCliResult } from '../src/company/cli.ts';
import type { CompanyServiceStatus } from '../src/company/types.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function result(id: CompanyCliId, authenticated = true): CompanyCliResult {
  return { id, available: true, status: authenticated ? 'authenticated' : 'unauthenticated', message: 'Safe CLI status', verification: 'cli-reported' };
}
const ids: CompanyCliId[] = ['lapi-cli', 'monitor-cli', 'lone-cli', 'dms-cli'];
const discovered: CompanyCliInfo[] = ids.map(id => ({ id, name: id, available: true, authMechanism: 'test', supportsStatus: true, supportsLogin: true }));
function fixture(authenticated = true) {
  const qboxStatus: CompanyServiceStatus = { id: 'qbox', label: 'QBox', state: 'ready', login: true, detail: 'Safe session status' };
  const cli = {
    stop: vi.fn(),
    discover: vi.fn(async () => discovered),
    status: vi.fn(async (id: CompanyCliId) => result(id, authenticated)),
    refresh: vi.fn(async (id: CompanyCliId) => result(id, authenticated)),
    openLogin: vi.fn(async (id: CompanyCliId) => result(id)),
  };
  const qbox = { status: vi.fn(async () => qboxStatus), refresh: vi.fn(async () => qboxStatus), openLogin: vi.fn(async () => {}) };
  let time = 1_700_000_000_000;
  const services = new CompanyServices({ cli, qbox, now: () => time++ });
  return { services, cli, qbox };
}

describe('company authentication service coordination', () => {
  it('coalesces overlapping refreshes into one discovery and one probe per integration', async () => {
    const { services, cli, qbox } = fixture();
    const gate = deferred<CompanyCliInfo[]>();
    cli.discover.mockReturnValueOnce(gate.promise);
    const first = services.refresh();
    const second = services.refresh();
    const third = services.refresh();
    expect(first).toBe(second);
    expect(first).toBe(third);
    gate.resolve(discovered);
    const status = await first;
    expect(status.phase).toBe('ready');
    expect(cli.discover).toHaveBeenCalledTimes(1);
    expect(cli.refresh.mock.calls.map(call => call[0])).toEqual(ids);
    expect(qbox.refresh).toHaveBeenCalledTimes(1);
    expect(cli.openLogin).not.toHaveBeenCalled();
    services.stop();
  });

  it('deduplicates LAPI and Monitor browser login while allowing an independent DMS login', async () => {
    const { services, cli } = fixture(false);
    await services.refresh();
    const sdk = deferred<CompanyCliResult>();
    const dms = deferred<CompanyCliResult>();
    cli.openLogin.mockImplementation(id => id === 'dms-cli' ? dms.promise : sdk.promise);
    services.login('lapi-cli');
    services.login('monitor-cli');
    services.login('lapi-cli');
    services.login('dms-cli');
    expect(cli.openLogin.mock.calls.map(call => call[0])).toEqual(['lapi-cli', 'dms-cli']);
    sdk.resolve(result('lapi-cli'));
    dms.resolve(result('dms-cli'));
    await vi.waitFor(() => expect(services.status().phase).not.toBe('refreshing'));
    expect(cli.discover.mock.calls.length).toBeGreaterThan(1);
    services.stop();
  });

  it.each(['cancelled', 'timeout'])('allows a fresh login after a %s attempt without retaining process errors', async (reason) => {
    const { services, cli } = fixture(false);
    await services.refresh();
    const attempt = deferred<CompanyCliResult>();
    cli.openLogin.mockReturnValueOnce(attempt.promise);
    services.login('lapi-cli');
    attempt.reject(new Error(`PRIVATE_TOKEN ${reason}`));
    await vi.waitFor(() => expect(services.status().phase).toBe('login_required'));
    expect(JSON.stringify(services.status())).not.toContain('PRIVATE_TOKEN');
    services.login('monitor-cli');
    expect(cli.openLogin.mock.calls.map(call => call[0])).toEqual(['lapi-cli', 'monitor-cli']);
    await vi.waitFor(() => expect(services.status().phase).toBe('login_required'));
    services.stop();
  });

  it('releases failed refresh singleflight so the next refresh can recover', async () => {
    const { services, cli } = fixture();
    cli.discover.mockRejectedValueOnce(new Error('PRIVATE_TOKEN discovery failed'));
    await expect(services.refresh()).resolves.toMatchObject({ phase: 'error' });
    const recovered = await services.refresh();
    expect(recovered.services.some(service => service.id === 'lapi-cli')).toBe(true);
    expect(cli.discover).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(services.status())).not.toContain('PRIVATE_TOKEN');
    services.stop();
  });

  it('contains one CLI probe failure without leaving every integration in checking', async () => {
    const { services, cli } = fixture();
    cli.refresh.mockImplementation(async id => {
      if (id === 'lone-cli') throw new Error('PRIVATE_TOKEN failed probe');
      return result(id);
    });
    const status = await services.refresh();
    expect(status.phase).not.toBe('checking');
    expect(status.services.find(service => service.id === 'lone-cli')?.state).toBe('error');
    expect(status.services.find(service => service.id === 'lapi-cli')?.state).toBe('ready');
    expect(JSON.stringify(status)).not.toContain('PRIVATE_TOKEN');
    services.stop();
  });

  it('clears a business rejection for the shared SSO group but not for an independent token', async () => {
    const { services, cli } = fixture();
    await services.refresh();
    services.requireLogin('dms-cli');
    services.requireLogin('lone-cli');
    services.requireLogin('monitor-cli');
    // One Keychain-backed login re-authenticates lapi-cli, monitor-cli and lone-cli together.
    services.login('lapi-cli');
    await vi.waitFor(() => expect(cli.discover.mock.calls.length).toBeGreaterThan(1));
    await services.refresh();
    const states = Object.fromEntries(services.status().services.map(service => [service.id, service.state]));
    expect(states['monitor-cli']).toBe('ready');
    expect(states['lone-cli']).toBe('ready');
    // DMS owns a long-lived account token and keeps its own rejection.
    expect(states['dms-cli']).toBe('login_required');
    services.stop();
  });

  it('preserves a 401 over repeated local cached logged-in reports', async () => {
    const { services } = fixture();
    await services.refresh();
    services.requireLogin('lapi-cli');
    const status = await services.refresh();
    expect(status.services.find(service => service.id === 'lapi-cli')?.state).toBe('login_required');
    expect(status.loginRequired).toBe(true);
    services.stop();
  });

  it('does not increment revisions solely for polling timestamps and returns isolated snapshots', async () => {
    const { services } = fixture();
    const first = await services.refresh();
    const second = await services.refresh();
    expect(second.revision).toBe(first.revision);
    expect(second.updatedAt).not.toBe(first.updatedAt);
    second.services[0]!.detail = 'caller mutation';
    expect(services.status().services[0]!.detail).not.toBe('caller mutation');
    services.stop();
  });

  it('queues a post-login check when a refresh is already in flight', async () => {
    const { services, cli } = fixture();
    await services.refresh();
    const check = deferred<CompanyCliInfo[]>();
    const login = deferred<CompanyCliResult>();
    cli.discover.mockReturnValueOnce(check.promise);
    cli.openLogin.mockReturnValueOnce(login.promise);
    const pending = services.refresh();
    services.login('lapi-cli');
    login.resolve(result('lapi-cli'));
    // Let login completion register its follow-up while discovery is blocked.
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    check.resolve(discovered);
    await pending;
    await vi.waitFor(() => expect(cli.discover).toHaveBeenCalledTimes(3));
    services.stop();
  });

  it('runs one shared SSO login plus the independent DMS login serially, coalescing extra clicks', async () => {
    const { services, cli } = fixture(false);
    await services.refresh();
    const first = deferred<CompanyCliResult>();
    let active = 0;
    let peak = 0;
    cli.openLogin.mockImplementation(async id => {
      active++; peak = Math.max(peak, active);
      const value = id === 'lapi-cli' ? await first.promise : result(id);
      active--;
      return value;
    });
    services.login('all');
    services.login('all');
    services.login('dms-cli');
    await vi.waitFor(() => expect(cli.openLogin).toHaveBeenCalledTimes(1));
    expect(cli.openLogin.mock.calls[0]?.[0]).toBe('lapi-cli');
    first.resolve(result('lapi-cli'));
    await vi.waitFor(() => expect(services.status().phase).not.toBe('refreshing'));
    // lapi-cli, monitor-cli and lone-cli share one Keychain token, so they cost one window;
    // dms-cli keeps its own account token and is the only other login.
    expect(cli.openLogin.mock.calls.map(call => call[0])).toEqual(['lapi-cli', 'dms-cli']);
    expect(peak).toBe(1);
    services.stop();
  });

  it('does not publish late checks after the service stops', async () => {
    const { services, cli } = fixture();
    const gate = deferred<CompanyCliInfo[]>();
    cli.discover.mockReturnValueOnce(gate.promise);
    const pending = services.refresh();
    services.stop();
    expect(cli.stop).toHaveBeenCalledTimes(1);
    const before = services.status();
    gate.resolve(discovered);
    await pending;
    expect(services.status()).toEqual(before);
    expect(() => services.login('lapi-cli')).toThrow('已停止');
  });
});
