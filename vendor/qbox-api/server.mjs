import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fromChatRequest, fromResponsesRequest, fromAnthropicRequest, fromGeminiRequest } from './proto/request.mjs';
import { buildChatRequest, buildResponsesRequest } from './proto/upstream.mjs';
import { readChatStream, readChatJson, readResponsesStream, readResponsesJson } from './proto/read.mjs';
import { collect, chatJson, responsesJson, anthropicJson, geminiJson, openStream } from './proto/emit.mjs';
import { ModelQueue, withRetry } from './proto/queue.mjs';

export const MODELS = [
  { id: 'gpt-6.1-sol', protocols: ['responses', 'chat'], chatPath: '/v1/chat/completions', context: 1048576 },
  { id: 'gpt-6-astra', protocols: ['responses', 'chat'], chatPath: '/v1/chat/completions' },
  { id: 'qwen3.8-max', protocols: ['chat'], chatPath: '/compatible-mode/v1/chat/completions', context: 1048576 },
  { id: 'glm-5.2', protocols: ['chat'], chatPath: '/compatible-mode/v1/chat/completions', context: 1048576 },
  { id: 'deepseek-v4.1-flash-1017', protocols: ['chat'], chatPath: '/compatible-mode/v1/chat/completions', context: 1048576 },
  { id: 'doubao-seed-2-1-pro-260628', protocols: ['chat'], chatPath: '/api/v3/chat/completions', context: 262144 },
  { id: 'MiniMax-M2.7-highspeed', protocols: ['chat'], chatPath: '/v1/chat/completions', context: 262144 },
];
const ALIASES = { gpt: 'gpt-6.1-sol', qwen: 'qwen3.8-max', glm: 'glm-5.2', deepseek: 'deepseek-v4.1-flash-1017', doubao: 'doubao-seed-2-1-pro-260628', minimax: 'MiniMax-M2.7-highspeed' };
// QBox names its login cookie per environment; the gateway host differs per environment too.
const ENVIRONMENTS = {
  huolala: { cookie: '_hll_identifier' },
  lalamove: { cookie: '_hll_identifier' },
  xl: { cookie: '_xl_identifier' },
};
const DEFAULT_UPSTREAMS = {
  huolala: 'https://gateway-office-public.huolala.work/model-gateway',
  lalamove: 'https://sg-gateway-office-public.lalamove.work/model-gateway',
  xl: 'https://gateway-office-public.xlcx.work/model-gateway',
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export class LoginRequired extends Error {
  constructor(message = '请在 QBox 完成登录，服务会自动恢复；客户端无需更换 API Key。') {
    super(message);
    this.name = 'LoginRequired';
  }
}

export class SessionManager {
  constructor(config, { fetchImpl = fetch, openQbox = async () => {}, notify = async () => {}, now = Date.now, log = () => {} } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.openQbox = openQbox;
    this.notify = notify;
    this.now = now;
    this.log = log;
    this.cookie = null;
    this.environment = null;
    this.checkedAt = 0;
    this.state = 'starting';
    this.inFlight = null;
    this.lastOpen = -Infinity;
    this.lastNotice = -Infinity;
    this.timer = null;
  }

  status() {
    return { state: this.state, environment: this.environment, has_session: Boolean(this.cookie), last_refresh: this.checkedAt ? new Date(this.checkedAt).toISOString() : null };
  }

  async promptLogin() {
    const now = this.now();
    if (now - this.lastOpen > 60000) {
      this.lastOpen = now;
      await this.openQbox().catch(() => {});
    }
    if (now - this.lastNotice > 300000) {
      this.lastNotice = now;
      await this.notify().catch(() => {});
    }
  }

  async readSession() {
    const response = await this.fetch(this.config.sessionUrl, { signal: AbortSignal.timeout(this.config.sessionTimeoutMs ?? 10000) });
    if (!response.ok) throw new LoginRequired();
    const session = await response.json();
    if (session.loginRequired || !session.hllIdentifier) throw new LoginRequired();
    const environment = session.environment || await this.readEnvironment();
    const spec = ENVIRONMENTS[environment];
    if (!spec) throw new LoginRequired(`QBox 当前环境为 ${environment}，暂不支持；支持 huolala / lalamove / xl。`);
    return { cookie: `${spec.cookie}=${session.hllIdentifier}`, environment };
  }

  // QBox 0.9.6 omits environment from /v1/session; read it from the settings route instead.
  async readEnvironment() {
    try {
      const url = new URL('/v1/files/app-settings', this.config.sessionUrl).toString();
      const response = await this.fetch(url, { signal: AbortSignal.timeout(this.config.sessionTimeoutMs ?? 10000) });
      if (!response.ok) return 'huolala';
      const settings = await response.json();
      return settings.environment || 'huolala';
    } catch { return 'huolala'; }
  }

  async refresh({ waitMs = 0, prompt = false } = {}) {
    // All callers share one refresh, including background polls and concurrent 401s.
    if (this.inFlight) {
      try { return await this.inFlight; }
      catch (error) { if (!waitMs) throw error; }
    }
    const task = (async () => {
      const deadline = this.now() + waitMs;
      for (;;) {
        try {
          const { cookie, environment } = await this.readSession();
          this.cookie = cookie;
          this.environment = environment;
          this.checkedAt = this.now();
          const recovered = this.state !== 'active';
          this.state = 'active';
          if (recovered) this.log('session_active');
          return cookie;
        } catch (error) {
          // A brief outage of QBox does not destroy a still-working upstream cookie.
          this.state = this.cookie ? 'cached' : 'login_required';
          if (prompt) await this.promptLogin();
          if (this.now() >= deadline) throw (error instanceof LoginRequired ? error : new LoginRequired('暂时读不到 QBox 登录态。请打开 QBox 并完成登录，服务会自动恢复。'));
          await delay(this.config.pollIntervalMs ?? 1500);
        }
      }
    })();
    this.inFlight = task;
    try { return await task; }
    finally { if (this.inFlight === task) this.inFlight = null; }
  }

  async getCookie() {
    if (this.cookie && this.now() - this.checkedAt < (this.config.cacheMs ?? 30000)) return this.cookie;
    try { return await this.refresh({ waitMs: this.cookie ? 0 : (this.config.loginWaitMs ?? 15000), prompt: !this.cookie }); }
    catch (error) { if (this.cookie) return this.cookie; throw error; }
  }

  async afterUnauthorized(rejectedCookie) {
    // Do not invalidate a newer session when an older in-flight request gets a 401.
    if (this.cookie && this.cookie !== rejectedCookie) return this.cookie;
    this.cookie = null;
    this.state = 'login_required';
    return this.refresh({ waitMs: this.config.loginWaitMs ?? 15000, prompt: true });
  }

  start() {
    this.refresh().catch(() => {});
    this.timer = setInterval(() => this.refresh().catch(() => {}), this.config.refreshIntervalMs ?? 60000);
    this.timer.unref();
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'access-control-allow-origin': '*' });
  res.end(body);
}
function failure(res, status, message, code) {
  json(res, status, { error: { message, type: status === 401 ? 'authentication_error' : 'api_error', code } });
}
function authorized(req, key, url) {
  const expected = Buffer.from(key);
  const equal = candidate => {
    if (typeof candidate !== 'string') return false;
    const bytes = Buffer.from(candidate.trim());
    return bytes.length === expected.length && timingSafeEqual(bytes, expected);
  };
  const bearer = (req.headers.authorization ?? '').trim().match(/^Bearer\s+(.+)$/i)?.[1];
  return [bearer, req.headers['x-api-key'], req.headers['x-goog-api-key'], url?.searchParams.get('key')].some(equal);
}
async function bodyJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw Object.assign(new Error('请求体超过 16 MB。'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('请求体必须是 JSON。'), { status: 400 }); }
}
async function authExpired(response) {
  if (response.status === 401) return true;
  if (response.status !== 403) return false;
  const text = await response.clone().text();
  // Model permissions/quotas must not be mistaken for an expired login.
  return /login_required|token_expired|登录已?过期|登录失效|未登录/i.test(text);
}

// Inbound protocol routing. Gemini puts the model and action in the path.
function matchRoute(pathname) {
  if (pathname === '/v1/chat/completions') return { client: 'chat' };
  if (pathname === '/v1/responses') return { client: 'responses' };
  if (pathname === '/v1/messages') return { client: 'anthropic' };
  if (pathname === '/v1/messages/count_tokens') return { client: 'anthropic', countTokens: true };
  const gemini = pathname.match(/^\/v1(?:beta)?\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
  if (gemini) {
    let model = gemini[1];
    try { model = decodeURIComponent(model); } catch { /* Leave an unknown encoded id to the normal model lookup. */ }
    return { client: 'gemini', model, stream: gemini[2] === 'streamGenerateContent' };
  }
  return undefined;
}

function upstreamErrorMessage(detail, status) {
  try {
    const parsed = JSON.parse(detail);
    return parsed.error?.message ?? parsed.msg ?? parsed.message ?? `上游返回 ${status}`;
  } catch { return detail?.slice(0, 300) || `上游返回 ${status}`; }
}

function failureFor(res, client, status, message, code = 'upstream_error') {
  if (client === 'anthropic') {
    const type = { 400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error', 429: 'rate_limit_error' }[status] ?? 'api_error';
    return json(res, status, { type: 'error', error: { type, message } });
  }
  if (client === 'gemini') {
    const name = { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 503: 'UNAVAILABLE', 504: 'DEADLINE_EXCEEDED' }[status] ?? 'INTERNAL';
    return json(res, status, { error: { code: status, message, status: name } });
  }
  return failure(res, status, message, code);
}

export function createGateway(config, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? (() => {});
  const sessions = options.sessions ?? new SessionManager(config, options);
  // Concurrency smoothing is local; it does not claim to discover the upstream QPS limit.
  const queue = options.queue ?? new ModelQueue({ default: config.perModelConcurrency ?? 8, maxWaiting: config.maxQueuedRequests ?? 64, ...(config.modelConcurrency ?? {}) });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? 'Authorization, Content-Type, OpenAI-Beta, X-Codex-Turn-State' });
      res.end(); return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      json(res, 200, { ok: true, service: 'qbox-api', session: sessions.status(), queue: queue.stats(), base_url: `http://127.0.0.1:${config.port}/v1` }); return;
    }
    if (!authorized(req, config.apiKey, url)) {
      const client = matchRoute(url.pathname)?.client;
      if (client) failureFor(res, client, 401, 'API Key 不正确。');
      else failure(res, 401, 'API Key 不正确。', 'invalid_api_key');
      return;
    }
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      json(res, 200, { object: 'list', data: MODELS.map(model => ({ id: model.id, object: 'model', created: 0, owned_by: 'qbox', ...(model.context ? { context_window: model.context } : {}), supported_protocols: ['responses', 'chat', 'anthropic', 'gemini'], upstream_protocols: model.protocols })) }); return;
    }
    // Gemini clients list models with a different envelope.
    if (req.method === 'GET' && (url.pathname === '/v1beta/models' || url.pathname === '/v1/models/gemini')) {
      json(res, 200, { models: MODELS.map(model => ({ name: `models/${model.id}`, displayName: model.id, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] })) }); return;
    }
    const route = matchRoute(url.pathname);
    const abort = new AbortController();
    req.on('aborted', () => abort.abort());
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    try {
      if (req.method === 'POST' && url.pathname === '/admin/refresh') {
        await sessions.refresh({ waitMs: config.loginWaitMs ?? 15000, prompt: true });
        json(res, 200, { ok: true, session: sessions.status() }); return;
      }
      if (req.method !== 'POST' || !route) { failure(res, 404, '支持 /v1/responses、/v1/chat/completions、/v1/messages、/v1beta/models/<model>:generateContent（含 streamGenerateContent）。', 'not_found'); return; }
      const body = await bodyJson(req);
      const requested = route.model ?? body.model;
      const model = MODELS.find(item => item.id === (ALIASES[requested] ?? requested));
      if (!model) { failureFor(res, route.client, 404, '未知模型；请从 /v1/models 返回的列表中选择。', 'model_not_found'); return; }

      if (route.countTokens) {
        // Local estimate: CJK characters count as one token, other text as ~4 characters per token.
        const canonical = fromAnthropicRequest(body);
        const text = [canonical.system.join('\n'), ...canonical.messages.flatMap(message => message.content.map(part => part.type === 'text' ? part.text : JSON.stringify(part.input ?? part.content ?? ''))), ...canonical.tools.map(tool => tool.name + ' ' + (tool.description ?? ''))].join('\n');
        const cjk = (text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
        const rest = text.length - cjk;
        res.setHeader('x-qbox-token-count', 'estimated');
        json(res, 200, { input_tokens: Math.max(1, Math.round(cjk + rest / 4)) });
        return;
      }

      // Same protocol on both sides stays a byte-for-byte pipe: no fidelity loss.
      const direct = (route.client === 'chat' || route.client === 'responses') && model.protocols.includes(route.client);
      const upstreamProtocol = direct ? route.client : model.protocols.includes('chat') ? 'chat' : 'responses';
      const stream = route.stream ?? Boolean(body.stream);
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(config.requestTimeoutMs ?? 600000)]);
      let cookie = await sessions.getCookie();
      let environment = sessions.environment ?? 'huolala';
      let conversion;
      let payload;
      if (direct) {
        body.model = model.id;
        payload = JSON.stringify(body);
      } else {
        const canonical = route.client === 'chat' ? fromChatRequest(body)
          : route.client === 'responses' ? fromResponsesRequest(body)
          : route.client === 'anthropic' ? fromAnthropicRequest(body)
          : fromGeminiRequest(body, model.id);
        conversion = canonical.metadata;
        canonical.model = model.id;
        canonical.stream = stream;
        payload = JSON.stringify(upstreamProtocol === 'chat' ? buildChatRequest(canonical, { stream }) : buildResponsesRequest(canonical, { stream }));
      }

      const headers = { 'content-type': 'application/json', 'accept': stream ? 'text/event-stream' : (req.headers.accept ?? '*/*'), 'Hll-Appid': 'fe-tools-api' };
      for (const name of ['openai-beta', 'x-codex-turn-state']) if (req.headers[name]) headers[name] = req.headers[name];
      const send = () => {
        // Snapshot the cached cookie/environment together for every attempt, including retries.
        if (sessions.cookie) { cookie = sessions.cookie; environment = sessions.environment ?? environment; }
        const custom = config.upstreamOrigin && config.upstreamOrigin !== DEFAULT_UPSTREAMS.huolala ? config.upstreamOrigin : undefined;
        const origin = config.upstreams?.[environment] ?? custom ?? DEFAULT_UPSTREAMS[environment] ?? config.upstreamOrigin;
        const upstreamUrl = origin + (upstreamProtocol === 'responses' ? '/v1/responses' : model.chatPath);
        return fetchImpl(upstreamUrl, { method: 'POST', headers: { ...headers, Cookie: cookie }, body: payload, signal });
      };

      const release = await queue.acquire(model.id, signal);
      try {
        let loginRetried = false;
        const last = await withRetry(async attempt => {
          let response;
          for (;;) {
            response = await send();
            if (!await authExpired(response)) break;
            await response.body?.cancel();
            if (loginRetried) {
              if (sessions.cookie === cookie) { sessions.cookie = null; sessions.state = 'login_required'; }
              await sessions.promptLogin();
              throw new LoginRequired();
            }
            loginRetried = true;
            log('session_retry', { model: model.id });
            cookie = await sessions.afterUnauthorized(cookie);
          }
          if (attempt > 0 && response.ok) log('retry_succeeded', { model: model.id, attempt });
          return { status: response.status, response };
        }, {
          retries: config.retryOnThrottle ?? 2,
          baseDelayMs: config.retryBaseDelayMs ?? 600,
          signal,
          onRetry: ({ attempt, status, delay }) => log('throttled_retry', { model: model.id, attempt, status, delay }),
        });
        await proxy(last.response);
      } finally {
        release();
      }

      async function proxy(upstream) {
        for (const [name, value] of upstream.headers) if (/^x-ratelimit-|^ratelimit-|^retry-after$/i.test(name)) res.setHeader(name, value);
        if (direct) {
        const responseHeaders = { 'access-control-allow-origin': '*', 'cache-control': 'no-cache', 'x-qbox-api': '1' };
        for (const name of ['content-type', 'x-request-id', 'retry-after', 'x-codex-turn-state']) {
          if (upstream.headers.has(name)) responseHeaders[name] = upstream.headers.get(name);
        }
        res.writeHead(upstream.status, responseHeaders);
        // Keep SSE bytes and tool-call events intact; never retry a started stream.
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
        else res.end();
        log('request', { model: model.id, protocol: route.client, upstream: upstreamProtocol, translated: false, status: upstream.status, environment });
        return;
      }

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => '');
        failureFor(res, route.client, upstream.status, upstreamErrorMessage(detail, upstream.status));
        log('request', { model: model.id, protocol: route.client, upstream: upstreamProtocol, translated: true, status: upstream.status, environment });
        return;
      }

      // Trust the upstream content type over our own request: a gateway may ignore stream:true.
      const upstreamIsSse = (upstream.headers.get('content-type') ?? '').includes('event-stream');
      const events = stream && upstreamIsSse && upstream.body
        ? (upstreamProtocol === 'chat' ? readChatStream(upstream.body) : readResponsesStream(upstream.body))
        : null;
      if (stream) {
        const writer = openStream(res, route.client, model.id, conversion);
        let finished = false;
        try {
          // A non-streaming upstream body still arrives as one JSON document.
          const source = events ?? (async function* () {
            const data = await upstream.json();
            yield* (upstreamProtocol === 'chat' ? readChatJson(data) : readResponsesJson(data));
          })();
          for await (const event of source) {
            if (event.type === 'text-delta') writer.text(event.text);
            else if (event.type === 'reasoning-delta') { /* reasoning is not re-emitted mid-stream by every client */ }
            else if (event.type === 'tool-start') writer.toolStart(event.index, event.id, event.name);
            else if (event.type === 'tool-delta') writer.toolDelta(event.index, event.json);
            else if (event.type === 'tool-end') writer.toolEnd(event.index, event.incomplete);
            else if (event.type === 'done') { writer.done(event.reason, event.usage); finished = true; }
            else if (event.type === 'error') { writer.error(event.message); finished = true; }
          }
          if (!finished) writer.done('stop', undefined);
        } catch (error) {
          if (!finished) writer.error(error.message ?? '上游响应中断');
        }
        log('request', { model: model.id, protocol: route.client, upstream: upstreamProtocol, translated: true, status: upstream.status, environment });
        return;
      }

      const data = upstreamProtocol === 'chat' ? readChatJson(await upstream.json()) : readResponsesJson(await upstream.json());
      const result = collect(data);
      const output = route.client === 'chat' ? chatJson(result, model.id)
        : route.client === 'responses' ? responsesJson(result, model.id, conversion)
        : route.client === 'anthropic' ? anthropicJson(result, model.id)
        : geminiJson(result, model.id);
      const responseHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'x-qbox-api': '1', 'access-control-allow-origin': '*' };
      const text = JSON.stringify(output);
      responseHeaders['content-length'] = Buffer.byteLength(text);
      res.writeHead(200, responseHeaders);
      res.end(text);
      log('request', { model: model.id, protocol: route.client, upstream: upstreamProtocol, translated: true, status: upstream.status, environment });
      }

    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      if (abort.signal.aborted) return;
      if (error instanceof LoginRequired) { failureFor(res, route?.client, 503, error.message, 'qbox_login_required'); return; }
      const status = error.name === 'TimeoutError' ? 504 : error.status ?? 502;
      failureFor(res, route?.client, status, error.status ? error.message : '上游请求暂时失败，请稍后重试。', error.code ?? (error.status ? 'invalid_request' : 'upstream_unavailable'));
      log('request_error', { kind: error.name });
    }
  });
  server.requestTimeout = 0;
  server.on('close', () => sessions.stop());
  return { server, sessions, queue };
}
