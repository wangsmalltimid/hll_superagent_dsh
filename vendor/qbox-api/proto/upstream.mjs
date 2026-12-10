// Canonical request -> upstream wire request, for both protocols the company gateway serves.

export function buildChatRequest(request, { stream }) {
  const messages = [];
  if (request.system.length) messages.push({ role: 'system', content: request.system.join('\n\n') });
  for (const message of request.messages) {
    if (message.role === 'tool') {
      for (const part of message.content) {
        messages.push({ role: 'tool', tool_call_id: part.toolCallId, content: part.content });
      }
      continue;
    }
    if (message.role === 'assistant') {
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('');
      const calls = message.content.filter(part => part.type === 'tool_use');
      if (!text && !calls.length) continue;
      const entry = { role: 'assistant', content: text };
      if (calls.length) {
        entry.tool_calls = calls.map((call, index) => ({
          id: call.id ?? `call_${index}`,
          type: 'function',
          function: { name: call.name, arguments: call.arguments ?? JSON.stringify(call.input ?? {}) },
        }));
        if (!text) entry.content = null;
      }
      messages.push(entry);
      continue;
    }
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('');
    if (text) messages.push({ role: 'user', content: text });
  }
  const body = { model: request.model, messages, stream };
  if (request.tools.length) {
    body.tools = request.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
    body.tool_choice = chatToolChoice(request.toolChoice);
  }
  if (request.maxTokens) body.max_completion_tokens = request.maxTokens;
  if (typeof request.temperature === 'number') body.temperature = request.temperature;
  if (typeof request.topP === 'number') body.top_p = request.topP;
  if (request.stop?.length) body.stop = request.stop;
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

function chatToolChoice(choice) {
  if (!choice) return 'auto';
  if (choice === 'auto' || choice === 'none' || choice === 'required') return choice;
  if (choice.name) return { type: 'function', function: { name: choice.name } };
  return 'auto';
}

export function buildResponsesRequest(request, { stream }) {
  const input = [];
  for (const message of request.messages) {
    if (message.role === 'tool') {
      for (const part of message.content) input.push({ type: 'function_call_output', call_id: part.toolCallId, output: part.content });
      continue;
    }
    if (message.role === 'assistant') {
      const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('');
      if (text) input.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
      for (const call of message.content.filter(part => part.type === 'tool_use')) {
        input.push({ type: 'function_call', call_id: call.id ?? 'call_0', name: call.name, arguments: call.arguments ?? JSON.stringify(call.input ?? {}) });
      }
      continue;
    }
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('');
    if (text) input.push({ role: 'user', content: [{ type: 'input_text', text }] });
  }
  const body = { model: request.model, input, stream, store: false };
  if (request.system.length) body.instructions = request.system.join('\n\n');
  if (request.tools.length) {
    body.tools = request.tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }));
    body.tool_choice = responsesToolChoice(request.toolChoice);
  }
  if (request.maxTokens) body.max_output_tokens = request.maxTokens;
  if (typeof request.temperature === 'number') body.temperature = request.temperature;
  if (typeof request.topP === 'number') body.top_p = request.topP;
  return body;
}

function responsesToolChoice(choice) {
  if (!choice) return 'auto';
  if (choice === 'auto' || choice === 'none' || choice === 'required') return choice;
  if (choice.name) return { type: 'function', name: choice.name };
  return 'auto';
}
