// Streaming parser: tolerate LF/CRLF, transport chunk splits and UTF-8 boundaries.
async function* sseFrames(body) {
  const decoder = new TextDecoder();
  let buffer = '', data = [], event;
  function* lines(final = false) {
    for (;;) {
      const end = buffer.search(/[\r\n]/);
      if (end < 0 || (!final && end === buffer.length - 1 && buffer[end] === '\r')) break;
      const line = buffer.slice(0, end);
      const width = buffer[end] === '\r' && buffer[end + 1] === '\n' ? 2 : 1;
      buffer = buffer.slice(end + width);
      if (!line) {
        if (data.length) yield { data: data.join('\n'), event };
        data = []; event = undefined;
      } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
    }
    if (final) {
      if (buffer.startsWith('data:')) data.push(buffer.slice(5).replace(/^ /, ''));
      buffer = '';
      if (data.length) yield { data: data.join('\n'), event };
      data = [];
    }
  }
  for await (const chunk of body) { buffer += decoder.decode(chunk, { stream: true }); yield* lines(); }
  buffer += decoder.decode();
  yield* lines(true);
}

export async function* sseData(body) { for await (const frame of sseFrames(body)) yield frame.data; }

function usageOf(usage) {
  if (!usage) return undefined;
  const input = usage.input_tokens ?? usage.prompt_tokens ?? 0;
  const output = usage.output_tokens ?? usage.completion_tokens ?? 0;
  return { input, output, total: usage.total_tokens ?? input + output };
}
const CHAT_FINISH = { stop: 'stop', length: 'length', tool_calls: 'tool_calls', function_call: 'tool_calls', content_filter: 'content_filter' };

export async function* readChatStream(body) {
  let usage, reason;
  const tools = new Map();
  for await (const data of sseData(body)) {
    if (data === '[DONE]') break;
    let chunk;
    try { chunk = JSON.parse(data); } catch { continue; }
    if (chunk.error) { yield { type: 'error', message: chunk.error.message ?? 'upstream error' }; return; }
    usage = usageOf(chunk.usage) ?? usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? choice.message ?? {};
    if (delta.reasoning_content) yield { type: 'reasoning-delta', text: delta.reasoning_content };
    if (Array.isArray(delta.content)) {
      for (const part of delta.content) if (typeof part?.text === 'string') yield { type: 'text-delta', text: part.text };
    } else if (delta.content) yield { type: 'text-delta', text: delta.content };
    for (const [position, call] of (delta.tool_calls ?? []).entries()) {
      const index = call.index ?? position;
      const prior = tools.get(index) ?? {};
      const id = call.id ?? prior.id;
      const name = call.function?.name ?? prior.name;
      if (!tools.has(index) || id !== prior.id || name !== prior.name) {
        yield { type: 'tool-start', index, id, name };
        tools.set(index, { id, name });
      }
      if (call.function?.arguments) yield { type: 'tool-delta', index, json: call.function.arguments };
    }
    if (choice.finish_reason) reason = CHAT_FINISH[choice.finish_reason] ?? 'stop';
  }
  for (const index of tools.keys()) yield { type: 'tool-end', index, incomplete: reason === 'length' };
  yield { type: 'done', reason: reason ?? (tools.size ? 'tool_calls' : 'stop'), usage };
}

export function readChatJson(json) {
  if (json.error) return [{ type: 'error', message: json.error.message ?? 'upstream error' }];
  const events = [], choice = json.choices?.[0] ?? {}, message = choice.message ?? {};
  if (message.reasoning_content) events.push({ type: 'reasoning-delta', text: message.reasoning_content });
  if (typeof message.content === 'string' && message.content) events.push({ type: 'text-delta', text: message.content });
  else if (message.refusal) events.push({ type: 'text-delta', text: message.refusal });
  else if (Array.isArray(message.content)) for (const part of message.content) if (part.text) events.push({ type: 'text-delta', text: part.text });
  (message.tool_calls ?? []).forEach((call, index) => {
    events.push({ type: 'tool-start', index, id: call.id, name: call.function?.name });
    const raw = call.function?.arguments;
    if (raw) events.push({ type: 'tool-delta', index, json: typeof raw === 'string' ? raw : JSON.stringify(raw) });
    events.push({ type: 'tool-end', index, incomplete: choice.finish_reason === 'length' });
  });
  events.push({ type: 'done', reason: CHAT_FINISH[choice.finish_reason] ?? (message.tool_calls?.length ? 'tool_calls' : 'stop'), usage: usageOf(json.usage) });
  return events;
}

export async function* readResponsesStream(body) {
  let usage, reason, terminal = false;
  const tools = new Map();
  const textItems = new Set();
  let nextIndex = 0;
  function* finalText(item) {
    if (textItems.has(item.id) || textItems.has(undefined)) return;
    for (const part of item.content ?? []) {
      const text = part.text ?? part.refusal;
      if (text) yield { type: 'text-delta', text };
    }
    textItems.add(item.id);
  }
  function* ensure(item, key) {
    if (!tools.has(key)) {
      const tool = { index: nextIndex++, id: item.call_id ?? item.id, name: item.name, args: '', ended: false };
      tools.set(key, tool);
      yield { type: 'tool-start', index: tool.index, id: tool.id, name: tool.name };
    }
  }
  function* finishItem(item, key) {
    yield* ensure(item, key);
    const tool = tools.get(key);
    if (tool.ended) return;
    const final = item.arguments ?? item.input;
    if (!tool.args && typeof final === 'string' && final) yield { type: 'tool-delta', index: tool.index, json: final };
    tool.ended = true;
    yield { type: 'tool-end', index: tool.index, incomplete: item.status === 'incomplete' };
  }
  for await (const frame of sseFrames(body)) {
    let event;
    try { event = JSON.parse(frame.data); } catch { continue; }
    const type = event.type ?? frame.event;
    if (type === 'response.output_text.delta' || type === 'response.refusal.delta') {
      textItems.add(event.item_id);
      if (event.delta) yield { type: 'text-delta', text: event.delta };
    }
    else if ((type === 'response.reasoning_text.delta' || type === 'response.reasoning_summary_text.delta') && event.delta) yield { type: 'reasoning-delta', text: event.delta };
    else if (type === 'response.output_item.added' && ['function_call', 'custom_tool_call'].includes(event.item?.type)) {
      yield* ensure(event.item, event.item.id ?? event.item_id);
    } else if (type === 'response.function_call_arguments.delta' || type === 'response.custom_tool_call_input.delta') {
      yield* ensure({ id: event.item_id }, event.item_id);
      const tool = tools.get(event.item_id);
      tool.args += event.delta ?? '';
      if (event.delta) yield { type: 'tool-delta', index: tool.index, json: event.delta };
    } else if (type === 'response.output_item.done' && ['function_call', 'custom_tool_call'].includes(event.item?.type)) {
      yield* finishItem(event.item, event.item.id ?? event.item_id);
    } else if (type === 'response.output_item.done' && event.item?.type === 'message') {
      yield* finalText(event.item);
    } else if (type === 'response.completed' || type === 'response.incomplete') {
      terminal = true;
      const response = event.response ?? {};
      for (const item of response.output ?? []) {
        if (['function_call', 'custom_tool_call'].includes(item.type)) yield* finishItem(item, item.id);
        else if (item.type === 'message') yield* finalText(item);
      }
      usage = usageOf(response.usage) ?? usage;
      reason = type === 'response.incomplete' || response.status === 'incomplete' ? 'length' : (tools.size ? 'tool_calls' : 'stop');
    } else if (type === 'response.failed' || type === 'error') {
      yield { type: 'error', message: event.response?.error?.message ?? event.error?.message ?? event.message ?? 'upstream error' }; return;
    }
  }
  if (!terminal) { yield { type: 'error', message: '上游流在完成事件之前结束。' }; return; }
  yield { type: 'done', reason: reason ?? 'stop', usage };
}

export function readResponsesJson(json) {
  if (json.error || json.status === 'failed') return [{ type: 'error', message: json.error?.message ?? 'upstream error' }];
  const events = [];
  let nextIndex = 0;
  for (const item of json.output ?? []) {
    if (item.type === 'message') {
      for (const part of item.content ?? []) {
        if (part.type === 'output_text' && part.text) events.push({ type: 'text-delta', text: part.text });
        else if (part.type === 'refusal' && part.refusal) events.push({ type: 'text-delta', text: part.refusal });
        if (part.type === 'reasoning_text' && part.text) events.push({ type: 'reasoning-delta', text: part.text });
      }
    } else if (item.type === 'reasoning') {
      for (const part of item.summary ?? item.content ?? []) if (part.text) events.push({ type: 'reasoning-delta', text: part.text });
    } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      const index = nextIndex++;
      events.push({ type: 'tool-start', index, id: item.call_id ?? item.id, name: item.name });
      const raw = item.arguments ?? item.input;
      if (raw) events.push({ type: 'tool-delta', index, json: typeof raw === 'string' ? raw : JSON.stringify(raw) });
      events.push({ type: 'tool-end', index, incomplete: item.status === 'incomplete' });
    }
  }
  events.push({ type: 'done', reason: json.status === 'incomplete' ? 'length' : (nextIndex ? 'tool_calls' : 'stop'), usage: usageOf(json.usage) });
  return events;
}
