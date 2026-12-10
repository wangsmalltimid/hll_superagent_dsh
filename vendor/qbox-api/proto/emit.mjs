// Canonical results/events -> client responses. No request-schema validation here.
import { randomUUID } from 'node:crypto';
const now = () => Math.floor(Date.now() / 1000);
const newId = prefix => `${prefix}${randomUUID().replaceAll('-', '').slice(0, 24)}`;

export function collect(events) {
  const result = { text: '', reasoning: '', tools: [], reason: 'stop', usage: undefined };
  const tools = new Map();
  for (const event of events) {
    if (event.type === 'text-delta') result.text += event.text;
    else if (event.type === 'reasoning-delta') result.reasoning += event.text;
    else if (event.type === 'tool-start') {
      const tool = tools.get(event.index) ?? { id: `call_${event.index}`, args: '' };
      if (event.id) tool.id = event.id;
      if (event.name) tool.name = event.name;
      tools.set(event.index, tool);
    } else if (event.type === 'tool-delta') { const tool = tools.get(event.index); if (tool) tool.args += event.json; }
    else if (event.type === 'tool-end') { const tool = tools.get(event.index); if (tool) tool.incomplete = Boolean(event.incomplete); }
    else if (event.type === 'done') { result.reason = event.reason ?? 'stop'; result.usage = event.usage; }
    else if (event.type === 'error') throw Object.assign(new Error(event.message), { upstream: true });
  }
  result.tools = [...tools.values()].filter(tool => tool.name);
  if (result.tools.length && result.reason === 'stop') result.reason = 'tool_calls';
  return result;
}
function parseArgs(raw) { return JSON.parse(raw || '{}'); }
function usageJson(usage) { return { prompt_tokens: usage?.input ?? 0, completion_tokens: usage?.output ?? 0, total_tokens: usage?.total ?? 0 }; }
const ANTHROPIC_STOP = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', content_filter: 'refusal' };
const GEMINI_FINISH = { stop: 'STOP', length: 'MAX_TOKENS', tool_calls: 'STOP', content_filter: 'SAFETY' };

function responseTool(tool, metadata, id, status = 'completed') {
  const definition = metadata?.[tool.name];
  id ??= newId(definition?.custom ? 'ctc_' : 'fc_');
  const base = { id, type: definition?.custom ? 'custom_tool_call' : 'function_call', status: tool.incomplete ? 'incomplete' : status, call_id: tool.id, name: definition?.name ?? tool.name };
  if (definition?.namespace) base.namespace = definition.namespace;
  if (definition?.custom) base.input = status === 'in_progress' ? '' : String(parseArgs(tool.args)?.input ?? '');
  else base.arguments = status === 'in_progress' ? '' : tool.args || '{}';
  return base;
}
function messageItem(text, id = newId('msg_'), status = 'completed') {
  return { id, type: 'message', status, role: 'assistant', content: status === 'in_progress' ? [] : [{ type: 'output_text', text, annotations: [] }] };
}
export function chatJson(result, model) {
  const message = { role: 'assistant', content: result.text || null };
  if (result.tools.length) message.tool_calls = result.tools.map(tool => ({ id: tool.id, type: 'function', function: { name: tool.name, arguments: tool.args || '{}' } }));
  if (result.reasoning) message.reasoning_content = result.reasoning;
  return { id: newId('chatcmpl-'), object: 'chat.completion', created: now(), model, choices: [{ index: 0, message, finish_reason: result.reason ?? 'stop' }], usage: usageJson(result.usage) };
}
export function responsesJson(result, model, { responseTools } = {}) {
  const output = [];
  if (result.reasoning) output.push({ id: newId('rs_'), type: 'reasoning', summary: [{ type: 'summary_text', text: result.reasoning }] });
  if (result.text) output.push(messageItem(result.text));
  for (const tool of result.tools) output.push(responseTool(tool, responseTools));
  const incomplete = result.reason === 'length' || result.reason === 'content_filter';
  return { id: newId('resp_'), object: 'response', created_at: now(), status: incomplete ? 'incomplete' : 'completed', model, output,
    parallel_tool_calls: result.tools.length > 1, tool_choice: 'auto', tools: [], error: null,
    incomplete_details: incomplete ? { reason: result.reason === 'length' ? 'max_output_tokens' : 'content_filter' } : null,
    usage: { input_tokens: result.usage?.input ?? 0, output_tokens: result.usage?.output ?? 0, total_tokens: result.usage?.total ?? 0 } };
}
export function anthropicJson(result, model) {
  const content = [];
  // Anthropic thinking signatures belong to its provider, not to this converter.
  if (result.text) content.push({ type: 'text', text: result.text });
  for (const tool of result.tools) content.push({ type: 'tool_use', id: tool.id, name: tool.name, input: parseArgs(tool.args) });
  return { id: newId('msg_'), type: 'message', role: 'assistant', model, content, stop_reason: ANTHROPIC_STOP[result.reason] ?? 'end_turn', stop_sequence: null,
    usage: { input_tokens: result.usage?.input ?? 0, output_tokens: result.usage?.output ?? 0 } };
}
export function geminiJson(result, model) {
  const parts = [];
  if (result.text) parts.push({ text: result.text });
  for (const tool of result.tools) parts.push({ functionCall: { id: tool.id, name: tool.name, args: parseArgs(tool.args) } });
  return { candidates: [{ content: { role: 'model', parts }, finishReason: GEMINI_FINISH[result.reason] ?? 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: result.usage?.input ?? 0, candidatesTokenCount: result.usage?.output ?? 0, totalTokenCount: result.usage?.total ?? 0 }, modelVersion: model };
}

function sse(res, event, data) {
  if (event) res.write(`event: ${event}\n`);
  res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
}

export function openStream(res, protocol, model, { responseTools } = {}) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-qbox-api': '1', 'access-control-allow-origin': '*' });
  const id = newId(protocol === 'chat' ? 'chatcmpl-' : protocol === 'responses' ? 'resp_' : 'msg_');
  const created = now(), records = [], tools = new Map();
  let sequence = 0, textRecord, ended = false;
  const emit = (type, data) => sse(res, type, { type, sequence_number: sequence++, ...data });
  const chat = (delta, finish_reason = null, extra = {}) => sse(res, null, { id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta, finish_reason }], ...extra });

  function startText() {
    if (textRecord) return textRecord;
    textRecord = { type: 'text', index: records.length, id: newId('msg_'), text: '', done: false };
    records.push(textRecord);
    if (protocol === 'responses') {
      emit('response.output_item.added', { output_index: textRecord.index, item: messageItem('', textRecord.id, 'in_progress') });
      emit('response.content_part.added', { item_id: textRecord.id, output_index: textRecord.index, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    } else if (protocol === 'anthropic') sse(res, 'content_block_start', { type: 'content_block_start', index: textRecord.index, content_block: { type: 'text', text: '' } });
    return textRecord;
  }
  function startTool(index, toolId, name) {
    let tool = tools.get(index);
    if (tool) {
      if (toolId) tool.id = toolId;
      if (name) tool.name = name;
      return tool;
    }
    tool = { type: 'tool', index: records.length, chatIndex: tools.size, itemId: newId(responseTools?.[name]?.custom ? 'ctc_' : 'fc_'), id: toolId ?? newId('call_'), name, args: '', done: false };
    tools.set(index, tool); records.push(tool);
    if (protocol === 'responses') emit('response.output_item.added', { output_index: tool.index, item: responseTool(tool, responseTools, tool.itemId, 'in_progress') });
    else if (protocol === 'anthropic') sse(res, 'content_block_start', { type: 'content_block_start', index: tool.index, content_block: { type: 'tool_use', id: tool.id, name, input: {} } });
    else if (protocol === 'chat') chat({ tool_calls: [{ index: tool.chatIndex, id: tool.id, type: 'function', function: { name, arguments: '' } }] });
    return tool;
  }
  function endTool(index, incomplete = false) {
    const tool = tools.get(index);
    if (!tool || tool.done) return;
    tool.incomplete = incomplete;
    if (protocol === 'anthropic') parseArgs(tool.args);
    tool.done = true;
    if (protocol === 'responses') {
      const item = responseTool(tool, responseTools, tool.itemId);
      if (item.type === 'custom_tool_call') {
        if (item.input) emit('response.custom_tool_call_input.delta', { item_id: tool.itemId, output_index: tool.index, delta: item.input });
        emit('response.custom_tool_call_input.done', { item_id: tool.itemId, output_index: tool.index, input: item.input });
      } else emit('response.function_call_arguments.done', { item_id: tool.itemId, output_index: tool.index, arguments: item.arguments });
      emit('response.output_item.done', { output_index: tool.index, item });
    } else if (protocol === 'anthropic') sse(res, 'content_block_stop', { type: 'content_block_stop', index: tool.index });
    else if (protocol === 'gemini') sse(res, null, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { id: tool.id, name: tool.name, args: parseArgs(tool.args) } }] }, index: 0 }] });
  }
  function endText() {
    if (!textRecord || textRecord.done) return;
    textRecord.done = true;
    const { index, id: itemId, text } = textRecord;
    if (protocol === 'responses') {
      emit('response.output_text.done', { item_id: itemId, output_index: index, content_index: 0, text });
      emit('response.content_part.done', { item_id: itemId, output_index: index, content_index: 0, part: { type: 'output_text', text, annotations: [] } });
      emit('response.output_item.done', { output_index: index, item: messageItem(text, itemId) });
    } else if (protocol === 'anthropic') sse(res, 'content_block_stop', { type: 'content_block_stop', index });
  }

  if (protocol === 'chat') chat({ role: 'assistant', content: '' });
  else if (protocol === 'responses') {
    const response = { id, object: 'response', created_at: created, status: 'in_progress', model, output: [] };
    emit('response.created', { response }); emit('response.in_progress', { response });
  } else if (protocol === 'anthropic') sse(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });

  return {
    text(delta) {
      if (ended) return;
      const item = startText(); item.text += delta;
      if (protocol === 'chat') chat({ content: delta });
      else if (protocol === 'responses') emit('response.output_text.delta', { item_id: item.id, output_index: item.index, content_index: 0, delta });
      else if (protocol === 'anthropic') sse(res, 'content_block_delta', { type: 'content_block_delta', index: item.index, delta: { type: 'text_delta', text: delta } });
      else sse(res, null, { candidates: [{ content: { role: 'model', parts: [{ text: delta }] }, index: 0 }] });
    },
    toolStart(index, toolId, name) { if (!ended) startTool(index, toolId, name); },
    toolDelta(index, value) {
      if (ended) return;
      const tool = tools.get(index);
      if (!tool) return;
      tool.args += value;
      if (protocol === 'chat') chat({ tool_calls: [{ index: tool.chatIndex, function: { arguments: value } }] });
      else if (protocol === 'responses' && !responseTools?.[tool.name]?.custom) emit('response.function_call_arguments.delta', { item_id: tool.itemId, output_index: tool.index, delta: value });
      else if (protocol === 'anthropic') sse(res, 'content_block_delta', { type: 'content_block_delta', index: tool.index, delta: { type: 'input_json_delta', partial_json: value } });
    },
    toolEnd(index, incomplete) { if (!ended) endTool(index, incomplete); },
    done(reason, usageValue) {
      if (ended) return;
      endText(); for (const index of tools.keys()) endTool(index, reason === 'length');
      ended = true;
      const usage = usageValue ?? { input: 0, output: 0, total: 0 };
      const finish = tools.size && (!reason || reason === 'stop') ? 'tool_calls' : reason ?? 'stop';
      if (protocol === 'chat') {
        chat({}, finish);
        sse(res, null, { id, object: 'chat.completion.chunk', created, model, choices: [], usage: usageJson(usage) });
        sse(res, null, '[DONE]');
      } else if (protocol === 'responses') {
        const response = responsesJson({ text: '', tools: [], reason: finish, usage }, model);
        Object.assign(response, { id, created_at: created, parallel_tool_calls: tools.size > 1,
          output: records.map(item => item.type === 'text' ? messageItem(item.text, item.id) : responseTool(item, responseTools, item.itemId)) });
        emit(response.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response });
      } else if (protocol === 'anthropic') {
        sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: ANTHROPIC_STOP[finish] ?? 'end_turn', stop_sequence: null }, usage: { input_tokens: usage.input, output_tokens: usage.output } });
        sse(res, 'message_stop', { type: 'message_stop' });
      } else sse(res, null, { candidates: [{ content: { role: 'model', parts: [] }, finishReason: GEMINI_FINISH[finish] ?? 'STOP', index: 0 }], usageMetadata: { promptTokenCount: usage.input, candidatesTokenCount: usage.output, totalTokenCount: usage.total }, modelVersion: model });
      res.end();
    },
    error(message) {
      if (ended) return;
      ended = true;
      if (protocol === 'anthropic') sse(res, 'error', { type: 'error', error: { type: 'api_error', message } });
      else if (protocol === 'responses') emit('response.failed', { response: { id, object: 'response', status: 'failed', error: { code: 'upstream_error', message } } });
      else if (protocol === 'chat') { sse(res, null, { error: { message, type: 'api_error' } }); sse(res, null, '[DONE]'); }
      else sse(res, null, { error: { message, status: 'INTERNAL' } });
      res.end();
    },
  };
}
