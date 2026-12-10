#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createGateway } from './server.mjs';
import { findNative, clientEnvironment, configurePi, configureDsh, dshArguments } from './clients.mjs';

const run = promisify(execFile);
const directory = path.join(os.homedir(), '.config/qbox-api');
const configFile = path.join(directory, 'config.json');
const label = 'local.qbox-api';
const target = `gui/${process.getuid()}/${label}`;
const plist = path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`);
function config() {
  const value = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  value.apiKey = fs.readFileSync(value.keyFile, 'utf8').trim();
  return value;
}
function start() {
  try { execFileSync('/bin/launchctl', ['print', target], { stdio: 'ignore' }); }
  catch { execFileSync('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, plist], { stdio: 'pipe' }); }
  execFileSync('/bin/launchctl', ['kickstart', target], { stdio: 'pipe' });
}
async function request(route, { method = 'GET' } = {}) {
  const value = config();
  const response = await fetch(`http://127.0.0.1:${value.port}${route}`, { method, headers: { Authorization: `Bearer ${value.apiKey}` }, signal: AbortSignal.timeout(25000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
  return data;
}

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  if (command === 'serve') {
    const value = config();
    const log = (event, fields = {}) => console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }));
    const openQbox = async () => { await run('/usr/bin/open', ['-g', value.appPath]); };
    const notify = async () => { await run('/usr/bin/osascript', ['-e', 'display notification "请在 QBox 完成登录，API 服务随后会自动恢复。" with title "QBox API"']); };
    const gateway = createGateway(value, { openQbox, notify, log });
    gateway.server.on('error', error => { console.error(JSON.stringify({ event: 'server_error', code: error.code })); process.exit(1); });
    gateway.server.listen(value.port, '127.0.0.1', () => {
      log('listening', { base_url: `http://127.0.0.1:${value.port}/v1` });
      gateway.sessions.start();
    });
    const stop = () => { gateway.sessions.stop(); gateway.server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
    return;
  }
  if (command === 'start') { start(); console.log('QBox API 后台服务已启动。'); return; }
  if (command === 'stop') { execFileSync('/bin/launchctl', ['bootout', target], { stdio: 'pipe' }); console.log('QBox API 已停止。'); return; }
  if (command === 'status') {
    const data = await request('/health');
    console.log(`服务：运行中\nBase URL：${data.base_url}\nQBox 登录态：${data.session.state}\nQBox 环境：${data.session.environment ?? '未知'}\n最近刷新：${data.session.last_refresh ?? '尚未成功'}`);
    return;
  }
  if (command === 'login') {
    try { await request('/health'); } catch { start(); await new Promise(resolve => setTimeout(resolve, 500)); }
    await request('/admin/refresh', { method: 'POST' });
    console.log('QBox 登录态已更新。所有客户端继续使用原来的 API Key 即可，无需重启。');
    return;
  }
  if (command === 'key') {
    const key = config().apiKey;
    if (args.includes('--copy')) { execFileSync('/usr/bin/pbcopy', [], { input: key }); }
    else { process.stdout.write(`${key}\n`); return; }
    console.log('API Key 已复制到剪贴板。');
    return;
  }
  if (command === 'codex') {
    const value = config();
    const native = findNative('codex', value);
    try { await request('/health'); } catch { start(); await new Promise(resolve => setTimeout(resolve, 500)); }
    const settings = {
      model_provider: 'qbox_api',
      model: 'gpt-6.1-sol',
      'model_providers.qbox_api.name': 'QBox API',
      'model_providers.qbox_api.base_url': `http://127.0.0.1:${value.port}/v1`,
      'model_providers.qbox_api.wire_api': 'responses',
      'model_providers.qbox_api.requires_openai_auth': false,
      'model_providers.qbox_api.env_key': 'QBOX_API_KEY',
    };
    const overrides = Object.entries(settings).flatMap(([key, item]) => ['-c', key + '=' + JSON.stringify(item)]);
    const environment = clientEnvironment(value.apiKey);
    const result = spawnSync(native, [...overrides, ...args], { env: environment, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    return;
  }
  if (command === 'pi' || command === 'dsh') {
    const value = config();
    const native = findNative(command, value);
    try { await request('/health'); } catch { start(); await new Promise(resolve => setTimeout(resolve, 500)); }
    let invocation;
    if (command === 'pi') {
      configurePi(value);
      invocation = ['--provider', 'qbox-api', '--model', 'gpt-6.1-sol', '--thinking', 'low', ...args];
    } else {
      const { profile, remaining } = dshArguments(args);
      const overlay = configureDsh(native, profile, value);
      const hasPort = remaining.some(argument => argument === '--port' || argument.startsWith('--port='));
      const inspecting = remaining.some(argument => ['--help', '-h', '--dump-config', '--dump-default-config', '--dump-config-schema'].includes(argument));
      const appArgs = profile === 'web' && !hasPort && !inspecting ? [...remaining, '--port', '0'] : remaining;
      invocation = ['--profile', profile, '--patch', overlay, ...appArgs];
    }
    const result = spawnSync(native, invocation, { env: clientEnvironment(value.apiKey), stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    return;
  }
  if (command === 'models') { const data = await request('/v1/models'); console.log(data.data.map(model => model.id).join('\n')); return; }
  if (command === 'config') {
    const value = config();
    console.log(`Base URL: http://127.0.0.1:${value.port}/v1\nAPI Key: 运行 qbox-api key --copy 复制\n默认模型: gpt-6.1-sol\n配置文件: ${configFile}`);
    return;
  }
  console.log('QBox API\n  qbox-api status      查看服务和登录状态\n  qbox-api key --copy  复制固定 API Key\n  qbox-api config      查看客户端接入参数\n  qbox-api login       重新读取 QBox 登录态\n  qbox-api codex       用 QBox 模型启动 Codex\n  qbox-api pi          用 QBox 模型启动 Pi\n  qbox-api dsh web     用 QBox 模型启动 DSH Web\n  qbox-api models      查看可用模型\n  qbox-api start/stop  启动或停止后台服务');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
