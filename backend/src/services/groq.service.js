const ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const modelName = () => process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-20b';
const enabled = () =>
  Boolean(process.env.GROQ_API_KEY?.trim()) &&
  process.env.AI_PRIMARY_PROVIDER?.trim().toLowerCase() !== 'gemini';
const bounded = (name, fallback, min, max) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
};
const providerError = (message, status = 503) => Object.assign(new Error(message), { status });
// Cooldowns are process-local; Groq quotas are still enforced by the provider.
const cooldowns = new Map();
let authCooldownUntil = 0;
const MAX_MODELS = 8;
function configuredModels() {
  return [
    ...new Set([
      modelName(),
      ...(process.env.GROQ_FALLBACK_MODELS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  ].slice(0, MAX_MODELS);
}
function cooling(model) {
  const until = cooldowns.get(model) || 0;
  if (until > Date.now()) return true;
  cooldowns.delete(model);
  return false;
}
function available(model) {
  return (
    enabled() &&
    authCooldownUntil <= Date.now() &&
    (model ? !cooling(model) : configuredModels().some((m) => !cooling(m)))
  );
}
function availableModels() {
  return configuredModels().filter((m) => available(m));
}
function backoff(error, model = modelName()) {
  const status = error.status;
  if (status === 401) {
    authCooldownUntil = Date.now() + 300000;
    return;
  }
  const ms =
    status === 429
      ? error.retryMs || 60000
      : [403, 404].includes(status)
        ? 300000
        : [400, 413, 422].includes(status)
          ? 0
          : 15000;
  if (ms > 0)
    cooldowns.set(model, Math.max(cooldowns.get(model) || 0, Date.now() + Math.max(1000, ms)));
}
function durationMs(value) {
  if (!value) return 0;
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i.exec(
    value.trim()
  );
  return m
    ? (Number(m[1] || 0) * 86400 +
        Number(m[2] || 0) * 3600 +
        Number(m[3] || 0) * 60 +
        Number(m[4] || 0)) *
        1000 +
        Number(m[5] || 0)
    : 0;
}
function retryDelay(headers) {
  const raw = headers.get('retry-after');
  const seconds = raw !== null && raw.trim() !== '' ? Number(raw) : NaN;
  const retry = Number.isFinite(seconds)
    ? Math.max(0, seconds * 1000)
    : Math.max(0, Date.parse(raw || '') - Date.now()) || 0;
  let wait = retry;
  for (const kind of ['requests', 'tokens']) {
    const remaining = headers.get(`x-ratelimit-remaining-${kind}`);
    if (remaining !== null && remaining.trim() !== '' && Number(remaining) === 0)
      wait = Math.max(wait, durationMs(headers.get(`x-ratelimit-reset-${kind}`)));
  }
  return Number.isFinite(wait) && wait > 0 ? wait : 60000;
}
// One total deadline for the whole Groq chain, not one deadline per fallback.
function routingSignal(signal) {
  return AbortSignal.any([
    AbortSignal.timeout(bounded('GROQ_TOTAL_TIMEOUT_MS', 180000, 1000, 900000)),
    ...(signal ? [signal] : []),
  ]);
}
function textMessages(contents, systemInstruction) {
  return [
    { role: 'system', content: systemInstruction },
    ...contents.map((turn) => {
      if (turn.parts.some((p) => typeof p.text !== 'string' || p.inlineData || p.fileData))
        throw providerError('Groq text routing cannot accept attachments', 400);
      return {
        role: turn.role === 'model' ? 'assistant' : 'user',
        content: turn.parts.map((p) => p.text).join('\n'),
      };
    }),
  ];
}
async function* sse(body) {
  if (!body) throw providerError('Groq returned no stream');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 2_000_000) throw providerError('Groq stream frame too large');
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        if (data === '[DONE]') return;
        const event = JSON.parse(data);
        if (event.error) throw providerError('Groq stream error');
        yield event;
      }
      if (done) throw providerError('Groq stream ended before completion');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function* completion(messages, { signal, tool, model }) {
  const firstController = new AbortController();
  const firstTimer = setTimeout(
    () => firstController.abort(),
    bounded('GROQ_FIRST_TOKEN_TIMEOUT_MS', 12000, 1000, 120000)
  );
  const combined = AbortSignal.any([
    firstController.signal,
    AbortSignal.timeout(bounded('GROQ_REQUEST_TIMEOUT_MS', 120000, 1000, 600000)),
    ...(signal ? [signal] : []),
  ]);
  const body = {
    model,
    messages,
    stream: true,
    max_completion_tokens: bounded('GROQ_MAX_COMPLETION_TOKENS', 4096, 256, 32768),
  };
  if (model.startsWith('openai/gpt-oss-')) body.reasoning_effort = 'low';
  if (tool) {
    body.tools = [{ type: 'function', function: tool }];
    body.tool_choice = 'auto';
    if (model.startsWith('openai/gpt-oss-')) body.parallel_tool_calls = false;
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.GROQ_API_KEY.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal: combined,
    });
    if (!res.ok) {
      const error = providerError(`Groq HTTP ${res.status}`, res.status);
      if (res.status === 429) error.retryMs = retryDelay(res.headers);
      await res.body?.cancel().catch(() => {});
      throw error;
    }
    let finish = null;
    for await (const event of sse(res.body)) {
      if (combined.aborted) throw combined.reason;
      const choice = event.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta || {};
      if (delta.content || delta.tool_calls?.length) clearTimeout(firstTimer);
      if (choice.finish_reason) finish = choice.finish_reason;
      yield delta;
    }
    if (!['stop', 'tool_calls', 'length'].includes(finish))
      throw providerError('Groq returned an incomplete response');
    yield { finish };
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (combined.aborted) throw providerError('Groq response timed out');
    throw error;
  } finally {
    clearTimeout(firstTimer);
    firstController.abort();
  }
}
async function* streamText({
  contents,
  systemInstruction,
  signal,
  searchTool,
  runSearchCall,
  maxToolRounds = 3,
  model = modelName(),
}) {
  const messages = textMessages(contents, systemInstruction);
  const sources = new Map();
  const total = signal || routingSignal();
  let emitted = false;
  for (let round = 0; round <= maxToolRounds; round++) {
    const calls = new Map();
    let text = '';
    let finish;
    for await (const delta of completion(messages, {
      signal: total,
      model,
      tool: round < maxToolRounds ? searchTool : null,
    })) {
      if (delta.finish) {
        finish = delta.finish;
        continue;
      }
      for (const fragment of delta.tool_calls || []) {
        const index = fragment.index ?? 0;
        if (!calls.has(index))
          calls.set(index, { id: '', type: 'function', function: { name: '', arguments: '' } });
        const call = calls.get(index);
        call.id += fragment.id || '';
        call.function.name += fragment.function?.name || '';
        call.function.arguments += fragment.function?.arguments || '';
        if (calls.size > 4 || call.function.arguments.length > 16000)
          throw providerError('Invalid Groq tool call');
      }
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        if (!emitted && sources.size) yield { type: 'sources', sources: [...sources.values()] };
        emitted = true;
        yield { type: 'token', text: delta.content };
      }
    }
    if (finish === 'length') throw providerError('Groq reached the output limit');
    if (!calls.size) {
      if (finish !== 'stop' || !text.trim()) throw providerError('Groq returned no final text');
      return;
    }
    if (finish !== 'tool_calls' || round >= maxToolRounds)
      throw providerError('Groq tool limit reached');
    const toolCalls = [...calls.values()];
    if (toolCalls.some((c) => !c.id || c.function.name !== searchTool.name))
      throw providerError('Invalid Groq tool call');
    messages.push({ role: 'assistant', content: text || null, tool_calls: toolCalls });
    yield { type: 'status', text: 'Searching the web...' };
    for (const call of toolCalls) {
      if (total.aborted) throw total.reason;
      let args;
      try {
        args = JSON.parse(call.function.arguments);
      } catch {
        throw providerError('Invalid Groq tool arguments');
      }
      const result = await runSearchCall({ name: call.function.name, args }, sources);
      if (total.aborted) throw total.reason;
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
    if (emitted && sources.size) yield { type: 'sources', sources: [...sources.values()] };
    yield { type: 'status', text: 'Thinking...' };
  }
  throw providerError('Groq search did not complete');
}
module.exports = {
  enabled,
  available,
  availableModels,
  backoff,
  modelName,
  streamText,
  routingSignal,
};
