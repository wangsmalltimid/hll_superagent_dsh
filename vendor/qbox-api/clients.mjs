import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { MODELS } from './server.mjs';

const OUTPUT_LIMITS = { 'gpt-6.1-sol': 128000, 'gpt-6-astra': 32768, 'qwen3.8-max': 65536, 'glm-5.2': 65536, 'deepseek-v4.1-flash-1017': 128000, 'doubao-seed-2-1-pro-260628': 131072, 'MiniMax-M2.7-highspeed': 100000 };

export function findNative(name, config = {}) {
  let npmPrefix;
  try { npmPrefix = execFileSync('npm', ['prefix', '-g'], { encoding: 'utf8' }).trim(); } catch {}
  const candidates = [config[`${name}Path`], path.join(os.homedir(), '.npm-global/bin', name), npmPrefix && path.join(npmPrefix, 'bin', name), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`];
  const native = candidates.find(candidate => candidate && fs.existsSync(candidate));
  if (!native) {
    const packages = { codex: '@openai/codex', pi: '@earendil-works/pi-coding-agent', dsh: '@deepseek-ai/dsh' };
    throw new Error(`先运行 npm install -g ${packages[name]}，再运行 qbox-api ${name}。`);
  }
  return native;
}

export function clientEnvironment(apiKey, environment = process.env) {
  const result = { ...environment, QBOX_API_KEY: apiKey };
  for (const name of ['NO_PROXY', 'no_proxy']) result[name] = [...new Set([...(result[name] ?? '').split(',').filter(Boolean), '127.0.0.1', 'localhost'])].join(',');
  return result;
}

function writeChanged(file, content, { backupDirectory } = {}) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  if (backupDirectory && fs.existsSync(file)) {
    fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
    fs.copyFileSync(file, path.join(backupDirectory, `${path.basename(file)}.${Date.now()}.${process.pid}.bak`));
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return true;
}

export function configurePi(config, { agentDirectory = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi/agent'), backupDirectory = path.join(os.homedir(), '.config/qbox-api/backups') } = {}) {
  const file = path.join(agentDirectory, 'models.json');
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const provider = {
    name: 'QBox API',
    baseUrl: `http://127.0.0.1:${config.port}/v1`,
    apiKey: '$QBOX_API_KEY',
    authHeader: true,
    api: 'openai-responses',
    models: MODELS.map(model => ({
      id: model.id,
      api: model.protocols.includes('responses') ? 'openai-responses' : 'openai-completions',
      reasoning: model.protocols.includes('responses'),
      input: ['text'],
      contextWindow: model.context ?? 128000,
      maxTokens: OUTPUT_LIMITS[model.id],
    })),
  };
  const next = { ...previous, providers: { ...previous.providers, 'qbox-api': provider } };
  writeChanged(file, JSON.stringify(next, null, 2) + '\n', { backupDirectory });
  return file;
}

function packageRoot(native) {
  let directory = path.dirname(fs.realpathSync(native));
  while (!fs.existsSync(path.join(directory, 'package.json'))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error('找不到 DSH 安装目录。');
    directory = parent;
  }
  return directory;
}

export function dshArguments(args) {
  const remaining = [...args];
  let profile = 'web';
  if (remaining[0] && !remaining[0].startsWith('-')) profile = remaining.shift();
  else {
    const index = remaining.indexOf('--profile');
    if (index >= 0) {
      profile = remaining[index + 1];
      remaining.splice(index, 2);
      if (!profile) throw new Error('--profile 后需要指定名称。');
    }
  }
  return { profile, remaining };
}

export function makeDshOverlay(YAML, raw, config) {
  const composed = YAML.parseDocument(raw);
  if (composed.errors.length) throw new Error('DSH 配置无法解析。');
  const rows = composed.contents?.items ?? [];
  const adapter = rows.find(row => row.get?.('id') === 'llm-pi-ai');
  const defaults = rows.find(row => row.get?.('id') === 'agent-default-model');
  if (!adapter || !defaults) throw new Error('此 DSH profile 缺少 llm-pi-ai 或 agent-default-model。');
  const document = new YAML.Document([]);
  const adapterConfig = adapter.get('config', true)?.clone() ?? document.createNode({});
  if (!adapterConfig.has('providers')) adapterConfig.set('providers', document.createNode({}));
  const providers = adapterConfig.get('providers', true);
  if (!YAML.isMap(providers)) throw new Error('DSH providers 需要是配置字典。');
  for (const [id, protocol] of [['qbox-api', 'responses'], ['qbox-chat', 'chat']]) {
    const models = MODELS.filter(model => protocol === 'responses' ? model.protocols.includes('responses') : !model.protocols.includes('responses')).map(model => ({
      id: model.id,
      contextWindow: model.context ?? 128000,
      maxTokens: OUTPUT_LIMITS[model.id],
      reasoningEfforts: protocol === 'responses' ? { low: 'low', medium: 'medium', high: 'high' } : false,
    }));
    providers.set(id, document.createNode({ displayName: protocol === 'responses' ? 'QBox GPT' : 'QBox Chat', apiKeyEnv: 'QBOX_API_KEY', api: protocol === 'responses' ? 'openai-responses' : 'openai-completions', baseURL: `http://127.0.0.1:${config.port}/v1`, transport: 'sse', models }));
  }
  const adapterRow = document.createNode({ id: 'llm-pi-ai', name: adapter.get('name') });
  adapterRow.set('config', adapterConfig);
  const defaultConfig = defaults.get('config', true)?.clone() ?? document.createNode({});
  defaultConfig.set('provider', 'qbox-api');
  defaultConfig.set('model', 'gpt-6.1-sol');
  defaultConfig.set('reasoningEffort', 'low');
  const defaultRow = document.createNode({ id: 'agent-default-model', name: defaults.get('name') });
  defaultRow.set('config', defaultConfig);
  document.contents.add(adapterRow);
  document.contents.add(defaultRow);
  return document.toString();
}

export function configureDsh(native, profile, config) {
  const require = createRequire(path.join(packageRoot(native), 'package.json'));
  const YAML = require('yaml');
  const raw = execFileSync(native, ['--profile', profile, '--dump-config'], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  const overlay = makeDshOverlay(YAML, raw, config);
  const file = path.join(os.homedir(), '.config/qbox-api', `dsh-${encodeURIComponent(profile)}.patch.yml`);
  writeChanged(file, overlay);
  return file;
}
