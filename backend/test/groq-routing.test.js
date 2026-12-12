const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
const gemini = [];
let geminiError = null;
process.env.GEMINI_MODEL = 'gemini-primary-test';
process.env.FALLBACK_MODELS = 'gemini-a,gemini-b,gemini-c,gemini-d';
class FakeGemini {
  models = {
    generateContentStream: async (args) => {
      gemini.push(args);
      if (geminiError) throw geminiError;
      return (async function* () {
        yield { candidates: [{ content: { parts: [{ text: 'Gemini reply' }] } }] };
      })();
    },
  };
  files = { delete: async () => {} };
}
Module._load = function (name, ...args) {
  if (name === '@google/genai') return { GoogleGenAI: FakeGemini };
  return originalLoad.call(this, name, ...args);
};
const { streamAIResponse } = require('../src/services/ai.service');
Module._load = originalLoad;
const groq = require('../src/services/groq.service');
const oldFetch = global.fetch;
const frames = (...events) =>
  new Response(
    events
      .map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\r\n\r\n`)
      .join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  );
const chunk = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] });
const reply = (text) =>
  frames(
    chunk({ reasoning: 'not visible' }),
    chunk({ content: text }),
    chunk({}, 'stop'),
    '[DONE]'
  );
async function collect(opts) {
  const events = [],
    models = [];
  for await (const event of streamAIResponse({
    message: 'Hello',
    ...opts,
    onModel: (m) => models.push(m),
  }))
    events.push(event);
  return {
    events,
    models,
    text: events
      .filter((x) => x.type === 'token')
      .map((x) => x.text)
      .join(''),
  };
}
function config(model, fallbacks = '') {
  process.env.GROQ_FALLBACK_MODELS = fallbacks;
  process.env.GROQ_API_KEY = 'mock-test-key';
  process.env.GROQ_MODEL = model;
  process.env.AI_PRIMARY_PROVIDER = 'groq';
  process.env.TAVILY_API_KEY = 'mock-search-key';
}
test.after(() => {
  global.fetch = oldFetch;
});
test('Groq primary preserves history and memory, emits only answer, and avoids Gemini', async () => {
  config('openai/gpt-oss-20b');
  const before = gemini.length;
  global.fetch = async (url, opts) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    const b = JSON.parse(opts.body);
    assert.equal(b.model, 'openai/gpt-oss-20b');
    assert.equal(b.reasoning_effort, 'low');
    assert.match(b.messages[0].content, /Studies IT/);
    assert.deepEqual(
      b.messages.slice(1).map((m) => m.role),
      ['user', 'assistant', 'user']
    );
    assert.equal(b.stream, true);
    return reply('Groq reply');
  };
  const result = await collect({
    history: [
      { role: 'user', text: 'Previous' },
      { role: 'ai', text: 'Earlier reply' },
    ],
    facts: ['Studies IT'],
  });
  assert.equal(result.text, 'Groq reply');
  assert.deepEqual(result.models, ['groq:openai/gpt-oss-20b']);
  assert.equal(gemini.length, before);
});
test('Groq tool fragments are reassembled and Tavily sources returned', async () => {
  config('tool-test');
  let n = 0;
  global.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    if (url.includes('tavily')) {
      assert.equal(b.query, 'current news');
      return Response.json({
        results: [{ title: 'Source', url: 'https://example.invalid/news', content: 'News' }],
      });
    }
    n++;
    if (n === 1)
      return frames(
        chunk({
          tool_calls: [
            { index: 0, id: 'call_1', function: { name: 'search_web', arguments: '{"query":' } },
          ],
        }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '"current news"}' } }] }),
        chunk({}, 'tool_calls'),
        '[DONE]'
      );
    assert.equal(b.messages.at(-1).role, 'tool');
    assert.equal(b.messages.at(-1).tool_call_id, 'call_1');
    return reply('Grounded answer');
  };
  const result = await collect({ message: 'What is the latest news?' });
  assert.equal(result.text, 'Grounded answer');
  assert.equal(n, 2);
  assert.deepEqual(result.events.find((e) => e.type === 'sources').sources, [
    { title: 'Source', url: 'https://example.invalid/news' },
  ]);
});
test('429 falls back to Gemini and applies cooldown', async () => {
  config('quota-test');
  let n = 0;
  global.fetch = async () => {
    n++;
    return new Response('{}', { status: 429, headers: { 'retry-after': '60' } });
  };
  const before = gemini.length;
  const first = await collect();
  assert.equal(first.text, 'Gemini reply');
  assert.equal(first.models[0], 'groq:quota-test');
  assert.equal(groq.available(), false);
  await collect();
  assert.equal(n, 1);
  assert.equal(gemini.length, before + 2);
});
test('attachments and attachment follow-ups stay on Gemini', async () => {
  config('attachment-test');
  global.fetch = async () => {
    assert.fail('Groq must not receive attachments');
  };
  const image = { mimeType: 'image/jpeg', data: 'YWJj' };
  const before = gemini.length;
  await collect({ images: [image] });
  await collect({
    history: [
      { role: 'user', text: 'Image', images: [image] },
      { role: 'ai', text: 'Description' },
    ],
  });
  await collect({ documents: [{ name: 'file.txt', text: 'document text' }] });
  assert.equal(gemini.length, before + 3);
});
test('partial Groq response is not mixed with Gemini after stream failure', async () => {
  config('partial-test');
  global.fetch = async () => frames(chunk({ content: 'Partial' }));
  const before = gemini.length;
  let text = '';
  await assert.rejects(async () => {
    for await (const e of streamAIResponse({ message: 'Hi' }))
      if (e.type === 'token') text += e.text;
  }, /ended before completion/);
  assert.equal(text, 'Partial');
  assert.equal(gemini.length, before);
});
test('cancellation does not start Gemini fallback', async () => {
  config('abort-test');
  const controller = new AbortController();
  global.fetch = async () => {
    controller.abort(new Error('Cancelled'));
    throw controller.signal.reason;
  };
  const before = gemini.length;
  await assert.rejects(collect({ signal: controller.signal }), /Cancelled/);
  assert.equal(gemini.length, before);
});
test('Gemini override and missing key bypass Groq', async () => {
  config('override-test');
  global.fetch = async () => {
    assert.fail('Groq should not be called');
  };
  process.env.AI_PRIMARY_PROVIDER = 'gemini';
  assert.equal((await collect()).text, 'Gemini reply');
  process.env.AI_PRIMARY_PROVIDER = 'groq';
  delete process.env.GROQ_API_KEY;
  assert.equal((await collect()).text, 'Gemini reply');
});

test('ordered fallback skips duplicate and blank models, retries a different model after 429', async () => {
  config('chain-a', ' chain-a, chain-b, ,chain-b,chain-c ');
  const called = [];
  const before = gemini.length;
  global.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    called.push(b.model);
    assert.match(b.messages[0].content, new RegExp(b.model + '\\.'));
    if (b.model === 'chain-a')
      return new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
    if (b.model === 'chain-b') return new Response('{}', { status: 404 });
    return reply('Third model reply');
  };
  assert.equal((await collect()).text, 'Third model reply');
  assert.deepEqual(called, ['chain-a', 'chain-b', 'chain-c']);
  called.length = 0;
  const next = await collect();
  assert.deepEqual(called, ['chain-c']);
  assert.deepEqual(next.models, ['groq:chain-c']);
  assert.equal(gemini.length, before);
});
test('cooldown respects retry-after and longer exhausted request reset, then primary recovers', async () => {
  config('recover-a', 'recover-b');
  const called = [];
  const realNow = Date.now;
  let time = realNow();
  Date.now = () => time;
  try {
    global.fetch = async (url, opts) => {
      const { model } = JSON.parse(opts.body);
      called.push(model);
      if (model === 'recover-a' && called.length === 1)
        return new Response('{}', {
          status: 429,
          headers: {
            'retry-after': '2',
            'x-ratelimit-remaining-requests': '0',
            'x-ratelimit-reset-requests': '2m3.5s',
          },
        });
      return reply(model);
    };
    assert.equal((await collect()).text, 'recover-b');
    time += 3000;
    assert.equal((await collect()).text, 'recover-b');
    time += 121000;
    assert.equal((await collect()).text, 'recover-a');
    assert.deepEqual(called, ['recover-a', 'recover-b', 'recover-b', 'recover-a']);
  } finally {
    Date.now = realNow;
  }
});
test('every Groq model exhausted falls back to Gemini and subsequent requests skip the entire chain', async () => {
  config('exhaust-a', 'exhaust-b,exhaust-c');
  const called = [];
  global.fetch = async (url, opts) => {
    called.push(JSON.parse(opts.body).model);
    return new Response('{}', { status: 429, headers: { 'retry-after': '3600' } });
  };
  assert.equal((await collect()).text, 'Gemini reply');
  assert.equal((await collect()).text, 'Gemini reply');
  assert.deepEqual(called, ['exhaust-a', 'exhaust-b', 'exhaust-c']);
});
test('fallback model supports Tavily and uses same model across tool rounds', async () => {
  config('search-a', 'search-b');
  let round = 0;
  const called = [];
  global.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body);
    if (url.includes('tavily'))
      return Response.json({
        results: [{ title: 'Test source', url: 'https://example.invalid', content: 'Test result' }],
      });
    called.push(b.model);
    if (b.model === 'search-a') return new Response('{}', { status: 503 });
    if (++round === 1)
      return frames(
        chunk({
          tool_calls: [
            {
              index: 0,
              id: 'call2',
              function: { name: 'search_web', arguments: '{"query":"news"}' },
            },
          ],
        }),
        chunk({}, 'tool_calls'),
        '[DONE]'
      );
    assert.equal(b.messages.at(-1).role, 'tool');
    return reply('Search fallback');
  };
  const r = await collect();
  assert.equal(r.text, 'Search fallback');
  assert.deepEqual(called, ['search-a', 'search-b', 'search-b']);
  assert.ok(r.events.some((e) => e.type === 'sources'));
});
test('partial answer does not try another Groq model or Gemini', async () => {
  config('partial-a', 'partial-b');
  const called = [];
  const before = gemini.length;
  global.fetch = async (url, opts) => {
    called.push(JSON.parse(opts.body).model);
    return frames(chunk({ content: 'Already visible' }));
  };
  await assert.rejects(collect(), /ended before completion/);
  assert.deepEqual(called, ['partial-a']);
  assert.equal(gemini.length, before);
});
test('cancellation stops remaining fallback models', async () => {
  config('cancel-a', 'cancel-b');
  const c = new AbortController();
  const before = gemini.length;
  let n = 0;
  global.fetch = async () => {
    n++;
    c.abort(new Error('User stopped'));
    throw c.signal.reason;
  };
  await assert.rejects(collect({ signal: c.signal }), /User stopped/);
  assert.equal(n, 1);
  assert.equal(gemini.length, before);
});
test('overall Groq deadline is shared across the fallback chain', async () => {
  config('deadline-a', 'deadline-b');
  process.env.GROQ_TOTAL_TIMEOUT_MS = '1000';
  const called = [];
  try {
    global.fetch = async (url, opts) => {
      called.push(JSON.parse(opts.body).model);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1500);
        opts.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(opts.signal.reason);
          },
          { once: true }
        );
      });
      return reply('Should not finish');
    };
    assert.equal((await collect()).text, 'Gemini reply');
    assert.deepEqual(called, ['deadline-a']);
  } finally {
    delete process.env.GROQ_TOTAL_TIMEOUT_MS;
  }
});
test('401 skips remaining Groq models because the key is shared', async () => {
  config('auth-a', 'auth-b');
  let n = 0;
  global.fetch = async () => {
    n++;
    return new Response('{}', { status: 401 });
  };
  assert.equal((await collect()).text, 'Gemini reply');
  assert.equal((await collect()).text, 'Gemini reply');
  assert.equal(n, 1);
});
test('Gemini tries all five configured models, then skips cooled models across attachment and text requests', async () => {
  process.env.AI_PRIMARY_PROVIDER = 'gemini';
  const before = gemini.length;
  geminiError = Object.assign(new Error('retry in 120s'), { status: 429 });
  try {
    await assert.rejects(collect(), { status: 429 });
    assert.deepEqual(
      gemini.slice(before).map((x) => x.model),
      ['gemini-primary-test', 'gemini-a', 'gemini-b', 'gemini-c', 'gemini-d']
    );
    await assert.rejects(collect(), { status: 503 });
    await assert.rejects(collect({ images: [{ mimeType: 'image/jpeg', data: 'YWJj' }] }), {
      status: 503,
    });
    assert.equal(gemini.length, before + 5);
  } finally {
    geminiError = null;
  }
});
