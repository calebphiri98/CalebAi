const { test } = require('node:test');
const assert = require('node:assert/strict');
const sdkPath = require.resolve('@google/genai');
const calls = { uploads: [], deletions: [], generation: [], active: 0, maxActive: 0 };
class FakeGoogleGenAI {
  files = {
    upload: async ({ file, config }) => {
      calls.active++;
      calls.maxActive = Math.max(calls.maxActive, calls.active);
      const name = `files/${await file.text()}`;
      calls.uploads.push({ name, config });
      await new Promise((resolve) => setImmediate(resolve));
      calls.active--;
      return { name, state: 'ACTIVE', uri: `https://example.invalid/${name}` };
    },
    delete: async ({ name }) => {
      calls.deletions.push(name);
    },
  };
  models = {
    generateContentStream: async (config) => {
      calls.generation.push(config);
      return (async function* () {
        yield { candidates: [{ content: { parts: [{ text: 'Mock response' }] } }] };
      })();
    },
  };
}
require.cache[sdkPath] = {
  id: sdkPath,
  filename: sdkPath,
  loaded: true,
  exports: { GoogleGenAI: FakeGoogleGenAI },
};
const { streamAIResponse } = require('../src/services/ai.service');
async function collect(options) {
  const out = [];
  for await (const event of streamAIResponse(options)) out.push(event);
  return out;
}

test('twenty images are all sent in original order, with bounded upload concurrency and cleanup', async () => {
  const images = Array.from({ length: 20 }, (_, i) => ({
    mimeType: 'image/jpeg',
    data: Buffer.from(`image-${i + 1}`).toString('base64'),
  }));
  const out = await collect({ message: 'Describe every image', images });
  assert.equal(calls.uploads.length, 20);
  assert.equal(calls.deletions.length, 20);
  assert.ok(calls.maxActive <= 3);
  const { contents, config } = calls.generation[0];
  const parts = contents[0].parts;
  assert.equal(parts.filter((p) => p.fileData).length, 20);
  assert.deepEqual(
    parts.filter((p) => p.fileData).map((p) => p.fileData.fileUri),
    images.map((_, i) => `https://example.invalid/files/image-${i + 1}`)
  );
  assert.ok(parts.some((p) => p.text === 'Image 20 of 20 in this message:'));
  assert.ok(config.httpOptions.timeout >= 900000);
  assert.ok(calls.uploads.every((u) => u.config.httpOptions.timeout >= 300000));
  assert.equal(config.thinkingConfig, undefined);
  assert.ok(out.some((e) => e.type === 'status' && e.text.includes('20/20')));
  assert.ok(out.some((e) => e.type === 'token'));
});
test('ordinary text retains fast model settings and does not upload files', async () => {
  const before = calls.uploads.length;
  await collect({ message: 'Hello' });
  assert.equal(calls.uploads.length, before);
  assert.equal(calls.generation.at(-1).config.thinkingConfig.thinkingLevel, 'minimal');
});
