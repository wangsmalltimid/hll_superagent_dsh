import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { nativeSsoLogin } from './terminal-login.ts';

export type CompanyCliId = 'lapi-cli' | 'monitor-cli' | 'lone-cli' | 'dms-cli' | 'hll-sso' | 'qbox-cli' | 'lark-cli' | 'jaf-cli';
export type CompanyCliStatus = 'authenticated' | 'unauthenticated' | 'unknown' | 'unsupported' | 'error';
export interface CompanyCliInfo {
  id: CompanyCliId;
  name: string;
  available: boolean;
  path?: string;
  authMechanism: string;
  sharedGroup?: string;
  supportsStatus: boolean;
  supportsLogin: boolean;
}
export interface CompanyCliResult {
  id: CompanyCliId;
  env?: string;
  available: boolean;
  status: CompanyCliStatus;
  message: string;
  exitCode?: number;
  verification: 'cli-reported';
}
export interface CompanyCliCommandResult { stdout: string; stderr: string; exitCode: number }
export interface CompanyCliAdapterOptions {
  home?: string;
  path?: string;
  signal?: AbortSignal;
  /** Injectable boundaries allow tests without running or authenticating real CLIs. */
  executable?: (path: string) => Promise<boolean>;
  run?: (file: string, args: readonly string[], timeoutMs: number) => Promise<CompanyCliCommandResult>;
  interactiveLogin?: (file: string, env: string, signal: AbortSignal) => Promise<boolean>;
}

const DEFINITIONS: ReadonlyArray<Omit<CompanyCliInfo, 'available' | 'path'>> = [
  { id: 'lapi-cli', name: 'LAPI', authMechanism: 'cli-auth-sdk / Keychain', sharedGroup: 'cli-auth-sdk', supportsStatus: true, supportsLogin: true },
  { id: 'monitor-cli', name: 'Monitor', authMechanism: 'cli-auth-sdk / Keychain', sharedGroup: 'cli-auth-sdk', supportsStatus: true, supportsLogin: true },
  { id: 'lone-cli', name: 'Lone', authMechanism: 'QBox / browser SSO', supportsStatus: true, supportsLogin: true },
  { id: 'dms-cli', name: 'DMS', authMechanism: 'SSO exchange / DMS account token', supportsStatus: true, supportsLogin: true },
  { id: 'hll-sso', name: 'HLL SSO', authMechanism: 'Official interactive login / dedicated native Terminal window', supportsStatus: true, supportsLogin: true },
  { id: 'qbox-cli', name: 'QBox CLI', authMechanism: 'QBox local session bridge', supportsStatus: false, supportsLogin: false },
  { id: 'lark-cli', name: 'Feishu CLI', authMechanism: 'Feishu user OAuth / app identity', supportsStatus: true, supportsLogin: false },
  { id: 'jaf-cli', name: 'JAF', authMechanism: 'Not verified', supportsStatus: false, supportsLogin: false },
];
const ENVIRONMENTS = new Set(['cn-stg', 'cn-pre', 'cn-prd', 'sg-stg', 'sg-pre', 'sg-prd', 'br-stg', 'br-pre', 'br-prd', 'xl-stg', 'xl-pre', 'xl-prd', 'de-prd', 'eu-prd', 'us-prd', 'ud-prd', 'dev-stg']);

async function isExecutable(file: string) {
  try { await access(file, constants.X_OK); return true; } catch { return false; }
}
function runCommand(file: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<CompanyCliCommandResult> {
  return new Promise((resolve) => {
    const child = execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8', windowsHide: true, signal,
      env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' } }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, exitCode: error ? (typeof error.code === 'number' ? error.code : -1) : 0 });
    });
    // These adapters never accept passwords or an interactive terminal prompt.
    child.stdin?.end();
  });
}
function installedCandidates(home: string, id: CompanyCliId) {
  const modules = join(home, '.npm-global', 'lib', 'node_modules');
  if (id === 'lark-cli') return [join(modules, '@larksuite', 'cli', 'bin', 'lark-cli')];
  if (id === 'hll-sso') return [join(modules, '@hll', 'sso-cli', 'dist', 'hll-sso.cjs')];
  if (id === 'qbox-cli') return [join(modules, '@hll', 'qbox-cli', 'bin', 'qbox-cli.mjs')];
  if (id === 'jaf-cli') return [join(modules, '@hll', id, 'bin', id), join(modules, '@hll', id, 'npm', 'bin', id)];
  return [join(modules, '@hll', id, 'bin', id)];
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function knownStatus(value: unknown): CompanyCliStatus | undefined {
  if (typeof value !== 'string') return;
  const status = value.trim().toLowerCase().replace(/[ _]+/g, '-');
  if (['logged-in', 'authenticated', 'valid', 'active'].includes(status)) return 'authenticated';
  if (['logged-out', 'not-logged-in', 'not-configured', 'unauthenticated', 'invalid', 'expired', 'missing', 'not-authenticated'].includes(status)) return 'unauthenticated';
}
/** Consume only an explicit state field; raw CLI output must never leave this module. */
function reportedStatus(id: CompanyCliId, output: string): CompanyCliStatus {
  try {
    const root = record(JSON.parse(output));
    const data = record(root?.data) ?? root;
    if (id === 'hll-sso' && typeof data?.valid === 'boolean') return data.valid ? 'authenticated' : 'unauthenticated';
    if (id === 'lark-cli') {
      const identities = record(data?.identities);
      const user = record(identities?.user);
      // App/bot availability is deliberately not evidence of a user login.
      // --verify can silently refresh an expiring user token: needs_refresh is
      // safe only when the CLI explicitly reports a verified, available user.
      const failed = [user?.status, user?.tokenStatus].some(value => typeof value === 'string'
        && ['verify-failed', 'expired', 'unavailable', 'invalid', 'not-configured', 'not-logged-in', 'logged-out', 'unauthenticated']
          .includes(value.trim().toLowerCase().replace(/[ _]+/g, '-')));
      if (user?.verified === false || user?.available === false || failed) return 'unauthenticated';
      if (user?.verified === true && user?.available === true) return 'authenticated';
      if (identities && !user) return 'unauthenticated';
      return knownStatus(user?.tokenStatus) === 'unauthenticated' || knownStatus(user?.status) === 'unauthenticated'
        ? 'unauthenticated' : 'unknown';
    }
    return knownStatus(data?.status) ?? 'unknown';
  } catch {
    if (id !== 'monitor-cli') return 'unknown';
    const status = /^\s*status\s*:\s*([^\r\n]+)\s*$/im.exec(output)?.[1];
    return knownStatus(status) ?? 'unknown';
  }
}

export function createCompanyCliAdapter(options: CompanyCliAdapterOptions = {}) {
  const home = options.home ?? homedir();
  const executable = options.executable ?? isExecutable;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const run = options.run ?? ((file, args, timeoutMs) => runCommand(file, args, timeoutMs, signal));
  const paths = (options.path ?? process.env.PATH ?? '').split(delimiter).filter(Boolean);

  async function find(id: CompanyCliId): Promise<string | undefined> {
    const candidates = installedCandidates(home, id);
    // lark-cli in PATH may be an application-specific bot wrapper. Only accept
    // the actual installation for that command, never the wrapper's identity.
    if (id !== 'lark-cli') candidates.push(...paths.map((dir) => join(dir, id)));
    for (const candidate of candidates) {
      if (!await executable(candidate)) continue;
      try { return await realpath(candidate); } catch { return candidate; }
    }
  }
  async function discover(): Promise<CompanyCliInfo[]> {
    return Promise.all(DEFINITIONS.map(async (definition) => {
      const path = await find(definition.id);
      return { ...definition, available: Boolean(path), ...(path ? { path } : {}) };
    }));
  }
  async function perform(id: CompanyCliId, env: string | undefined, login: boolean): Promise<CompanyCliResult> {
    const result = (status: CompanyCliStatus, message: string, available = true, exitCode?: number): CompanyCliResult => ({
      id, ...(env ? { env } : {}), available, status, message, verification: 'cli-reported', ...(exitCode === undefined ? {} : { exitCode }),
    });
    const definition = DEFINITIONS.find((item) => item.id === id);
    if (!definition) return result('unsupported', '不支持的 CLI。', false);
    // Reject arbitrary arguments before resolving or executing anything.
    if (env !== undefined && !(ENVIRONMENTS.has(env) || (id === 'hll-sso' && ['stg', 'pre', 'prd'].includes(env)))) {
      return result('error', '环境参数无效。', false);
    }
    const file = await find(id);
    if (!file) return result('unsupported', '尚未安装可用的 CLI。', false);
    if (!definition.supportsStatus) return result('unsupported', id === 'qbox-cli' ? '请使用 QBox 会话连接检查。' : '尚未验证此 CLI 的认证命令。');
    if (login && !definition.supportsLogin) return result('unsupported', id === 'hll-sso'
      ? '请在终端运行 hll-sso login；该命令需要交互式密码和验证码。'
      : '飞书用户授权需要选择业务域或 scope，请使用飞书授权入口。');
    const targetEnv = env ?? 'cn-prd';
    let args: string[];
    if (id === 'hll-sso') {
      if (targetEnv.includes('-') && !targetEnv.startsWith('cn-')) return result('unsupported', 'hll-sso 仅支持国内 stg、pre、prd 环境。');
      const ssoEnv = targetEnv.replace(/^cn-/, '');
      if (login) {
        try {
          const interactive = options.interactiveLogin ?? ((file: string, env: string, signal: AbortSignal) => nativeSsoLogin(file, env, { signal }));
          const completed = await interactive(file, ssoEnv, signal);
          if (!completed || signal.aborted) return result('unauthenticated', 'HLL SSO 登录未完成、已取消或超时。请在专用终端窗口重新登录。');
          // A zero exit from the window is not proof: verify the official cache again.
          return perform(id, env, false);
        } catch {
          return result('error', '无法打开 HLL SSO 交互登录窗口。请确认 macOS Terminal 可用，再重试。');
        }
      }
      args = ['--json', '--env', ssoEnv, 'token', 'validate'];
    } else if (id === 'lark-cli') {
      args = ['auth', 'status', '--json', '--verify'];
    } else {
      args = ['auth', login ? 'login' : 'status', '--env', targetEnv];
    }
    let response: CompanyCliCommandResult;
    try { response = await run(file, args, login ? 180_000 : 20_000); }
    catch { return result('error', 'CLI 执行失败，未返回认证信息。'); }
    // stdout/stderr can contain bearer credentials, callback URLs and account
    // details. Never include either stream (or thrown process errors) in results.
    if (login) {
      if (response.exitCode !== 0) return result('error', '登录未完成或已超时，请在浏览器完成登录后重试。', true, response.exitCode);
      return perform(id, env, false);
    }
    const status = reportedStatus(id, response.stdout);
    if (status !== 'unknown') return result(status, id === 'hll-sso'
      ? status === 'authenticated' ? 'HLL SSO 原生缓存已在线验证有效。' : 'HLL SSO 缓存未登录或已失效。点击登录窗口，在专用终端完成账号、密码和验证码输入。'
      : status === 'authenticated' ? 'CLI 报告已有登录态。' : 'CLI 报告未登录或登录态已失效。', true, response.exitCode);
    if (id === 'hll-sso' && response.exitCode === 3) return result('unauthenticated', 'SSO 登录态无效。', true, response.exitCode);
    return result(response.exitCode === 0 ? 'unknown' : 'error', response.exitCode === 0
      ? 'CLI 未报告可识别的用户认证状态。' : 'CLI 检查失败；未触发自动登录。', true, response.exitCode);
  }
  return {
    stop: () => controller.abort(),
    discover,
    status: (id: CompanyCliId, env?: string) => perform(id, env, false),
    // Background refresh is intentionally a bounded, non-interactive status
    // probe. Only the explicit openLogin action may launch a browser.
    refresh: (id: CompanyCliId, env?: string) => perform(id, env, false),
    openLogin: (id: CompanyCliId, env?: string) => perform(id, env, true),
  };
}
export type CompanyCliAdapter = ReturnType<typeof createCompanyCliAdapter>;
