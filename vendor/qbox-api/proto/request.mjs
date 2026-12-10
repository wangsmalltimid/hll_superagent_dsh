// Canonical request model shared by every inbound and outbound protocol.

export function textParts(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap(part => {
    if (typeof part === 'string') return [{ type: 'text', text: part }];
    if (!part || typeof part !== 'object') return [];
    if (part.type === 'text' && typeof part.text === 'string') return [{ type: 'text', text: part.text }];
    // OpenAI input_text/output_text and Anthropic text blocks all become one shape.
    if (typeof part.text === 'string' && part.type !== 'tool_result') return [{ type: 'text', text: part.text }];
    return [];
  });
}

export function joinText(parts) {
  return parts.filter(part => part.type === 'text').map(part => part.text).join('');
}

function toolChoiceValue(value) {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (value.type === 'auto') return 'auto';
  if (value.type === 'any') return 'required';
  if (value.type === 'none') return 'none';
  if (value.type === 'tool' && value.name) return { name: value.name };
  if ((value.type === 'function' || value.type === 'custom') && value.name) return { name: value.name };
  if (value.type === 'function' && value.function?.name) return { name: value.function.name };
  return undefined;
}

export function emptyRequest({ model, stream = false }) {
  return { model, stream, system: [], messages: [], tools: [], toolChoice: undefined, maxTokens: undefined, temperature: undefined, topP: undefined, stop: undefined, metadata: {} };
}

// Append text/system fragments onto the trailing assistant message so consecutive
// fragments collapse into one turn instead of producing empty assistant turns.
function appendAssistant(request, parts) {
  if (!parts.length) return;
  const last = request.messages.at(-1);
  if (last?.role === 'assistant') last.content.push(...parts);
  else request.messages.push({ role: 'assistant', content: [...parts] });
}

export function appendMessage(request, role, parts) {
  if (!parts.length) return;
  if (role === 'assistant') return appendAssistant(request, parts);
  request.messages.push({ role, content: parts });
}

export function fromChatRequest(body) {
  const request = emptyRequest({ model: body.model, stream: Boolean(body.stream) });
  for (const message of body.messages ?? []) {
    const role = message.role;
    if (role === 'system' || role === 'developer') {
      const parts = textParts(message.content);
      if (parts.length) request.system.push(joinText(parts));
      continue;
    }
    if (role === 'tool') {
      request.messages.push({ role: 'tool', content: [{ type: 'tool_result', toolCallId: message.tool_call_id, content: joinText(textParts(message.content)) }] });
      continue;
    }
    const parts = textParts(message.content);
    for (const call of message.tool_calls ?? []) {
      const raw = call.function?.arguments ?? '{}';
      let input = {};
      try { input = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw; } catch { input = {}; }
      parts.push({ type: 'tool_use', id: call.id, name: call.function?.name, input, arguments: typeof raw === 'string' ? raw : JSON.stringify(raw) });
    }
    if (role === 'assistant') appendMessage(request, 'assistant', parts);
    else if (parts.length) appendMessage(request, 'user', parts);
  }
  applyTools(request, (body.tools ?? []).map(tool => tool?.function ? { name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters } : tool), body.tool_choice);
  request.maxTokens = body.max_completion_tokens ?? body.max_tokens;
  request.temperature = body.temperature;
  request.topP = body.top_p;
  request.stop = body.stop;
  return request;
}

export function fromResponsesRequest(body) {
  const request = emptyRequest({ model: body.model, stream: Boolean(body.stream) });
  if (typeof body.instructions === 'string' && body.instructions.trim()) request.system.push(body.instructions);
  const input = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : (body.input ?? []);
  const declarations = [...(body.tools ?? []), ...input.filter(item => item?.type === 'additional_tools').flatMap(item => item.tools ?? [])];
  const tools = [...new Map(flattenResponsesTools(declarations).map(tool => [tool.name, tool])).values()];
  request.metadata.responseTools = Object.fromEntries(tools.map(tool => [tool.name, { name: tool.clientName, namespace: tool.namespace, custom: tool.custom }]));
  const wireName = item => tools.find(tool => tool.clientName === item.name && tool.namespace === item.namespace)?.name ?? (item.namespace ? `${item.namespace}__${item.name}` : item.name);
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      request.messages.push({ role: 'tool', content: [{ type: 'tool_result', toolCallId: item.call_id ?? item.id, content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '') }] });
      continue;
    }
    if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      let parsed = {};
      const raw = item.arguments ?? item.input ?? '{}';
      try { parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw ?? {}); } catch { parsed = {}; }
      if (item.type === 'custom_tool_call') parsed = { input: typeof raw === 'string' ? raw : JSON.stringify(raw ?? '') };
      appendMessage(request, 'assistant', [{ type: 'tool_use', id: item.call_id ?? item.id, name: wireName(item), input: parsed, arguments: item.type === 'custom_tool_call' ? JSON.stringify(parsed) : typeof raw === 'string' ? raw : JSON.stringify(raw) }]);
      continue;
    }
    if (item.type === 'reasoning' || item.type === 'additional_tools') continue;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'developer' || item.role === 'system' ? 'system' : 'user';
    const parts = textParts(item.content);
    if (role === 'system') { if (parts.length) request.system.push(joinText(parts)); continue; }
    appendMessage(request, role, parts);
  }
  applyTools(request, tools, body.tool_choice);
  if (request.toolChoice?.name) request.toolChoice.name = wireName(body.tool_choice);
  request.maxTokens = body.max_output_tokens;
  request.temperature = body.temperature;
  request.topP = body.top_p;
  return request;
}

// Responses tools are flat ({type,name,parameters}); chat tools nest under function.
function flattenResponsesTools(tools, namespace) {
  return (tools ?? []).flatMap(tool => {
    if (!tool || typeof tool !== 'object') return [];
    if (tool.type === 'namespace') return flattenResponsesTools(tool.tools, tool.name);
    if (tool.type !== 'function' && tool.type !== 'custom') return [];
    return [{ name: namespace ? `${namespace}__${tool.name}` : tool.name, clientName: tool.name, namespace, description: tool.description,
      parameters: tool.type === 'custom' ? { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } : tool.parameters,
      custom: tool.type === 'custom' }];
  });
}

export function fromAnthropicRequest(body) {
  const request = emptyRequest({ model: body.model, stream: Boolean(body.stream) });
  if (typeof body.system === 'string') request.system.push(body.system);
  else if (Array.isArray(body.system)) { const parts = textParts(body.system); if (parts.length) request.system.push(joinText(parts)); }
  for (const message of body.messages ?? []) {
    const parts = [];
    const blocks = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : (message.content ?? []);
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text') parts.push({ type: 'text', text: block.text ?? '' });
      else if (block.type === 'tool_use') parts.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input ?? {} });
      else if (block.type === 'tool_result') {
        const content = typeof block.content === 'string' ? block.content : joinText(textParts(block.content ?? []));
        parts.push({ type: 'tool_result', toolCallId: block.tool_use_id, content });
      }
    }
    appendMixedParts(request, message.role === 'assistant' ? 'assistant' : 'user', parts);
  }
  applyTools(request, (body.tools ?? []).map(tool => ({ name: tool.name, description: tool.description, parameters: tool.input_schema })), body.tool_choice);
  request.maxTokens = body.max_tokens;
  request.temperature = body.temperature;
  request.topP = body.top_p;
  request.stop = Array.isArray(body.stop_sequences) ? body.stop_sequences : undefined;
  return request;
}

export function fromGeminiRequest(body, model) {
  const request = emptyRequest({ model, stream: false });
  const pendingCalls = [];
  let nextCall = 0;
  const systemParts = textParts(body.systemInstruction?.parts ?? body.system_instruction?.parts ?? []);
  if (systemParts.length) request.system.push(joinText(systemParts));
  for (const entry of body.contents ?? []) {
    const parts = [];
    for (const part of entry.parts ?? []) {
      if (typeof part.text === 'string') parts.push({ type: 'text', text: part.text });
      else if (part.functionCall) {
        const call = part.functionCall;
        const id = call.id ?? `call_${nextCall++}`;
        pendingCalls.push({ id, name: call.name });
        parts.push({ type: 'tool_use', id, name: call.name, input: call.args ?? {} });
      } else if (part.functionResponse) {
        const result = part.functionResponse;
        const index = pendingCalls.findIndex(call => result.id ? call.id === result.id : call.name === result.name);
        const call = index >= 0 ? pendingCalls.splice(index, 1)[0] : undefined;
        parts.push({ type: 'tool_result', toolCallId: result.id ?? call?.id ?? result.name, content: JSON.stringify(result.response ?? {}) });
      }
    }
    appendMixedParts(request, entry.role === 'model' ? 'assistant' : 'user', parts);
  }
  const declarations = body.tools?.flatMap(tool => tool.functionDeclarations ?? tool.function_declarations ?? []) ?? [];
  const calling = body.toolConfig?.functionCallingConfig ?? body.tool_config?.function_calling_config;
  const mode = calling?.mode;
  applyTools(request, declarations.map(item => ({ name: item.name, description: item.description, parameters: item.parameters ?? item.parametersJsonSchema })), mode === 'NONE' ? 'none' : mode === 'ANY' ? (calling.allowedFunctionNames?.length === 1 ? { type: 'function', name: calling.allowedFunctionNames[0] } : 'required') : undefined);
  const config = body.generationConfig ?? body.generation_config ?? {};
  request.maxTokens = config.maxOutputTokens ?? config.max_output_tokens;
  request.temperature = config.temperature;
  request.topP = config.topP ?? config.top_p;
  request.stop = config.stopSequences ?? config.stop_sequences;
  return request;
}

function appendMixedParts(request, role, parts) {
  let group = [];
  for (const part of parts) {
    if (part.type === 'tool_result') {
      appendMessage(request, role, group); group = [];
      request.messages.push({ role: 'tool', content: [part] });
    } else group.push(part);
  }
  appendMessage(request, role, group);
}

function applyTools(request, tools, toolChoice) {
  const seen = new Set();
  for (const tool of tools ?? []) {
    if (!tool?.name || seen.has(tool.name)) continue;
    seen.add(tool.name);
    request.tools.push({ name: tool.name, description: tool.description ?? '', parameters: tool.parameters ?? { type: 'object', properties: {} }, custom: Boolean(tool.custom) });
  }
  request.toolChoice = toolChoiceValue(toolChoice);
}
