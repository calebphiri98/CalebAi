const { test } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../src/services/auth');
const { cleanDocuments } = require('../src/services/documents.service');
test('passwords are salted and verified', async () => {
  const hash = await auth.passwordHash('example-password');
  assert(await auth.verify('example-password', hash));
  assert.equal(await auth.verify('incorrect-password', hash), false);
  assert.notEqual(hash, await auth.passwordHash('example-password'));
});
test('long text is not silently truncated at the old 60,000 character limit', async () => {
  const text = 'hello world '.repeat(12000).trim();
  const result = await cleanDocuments([
    { name: 'large.txt', data: Buffer.from(text).toString('base64') },
  ]);
  assert(result.ok);
  assert.equal(result.documents[0].text, text);
  assert.equal(result.documents[0].truncated, false);
});
test('excess extracted text is rejected explicitly', async () => {
  const result = await cleanDocuments([
    { name: 'oversize.txt', data: Buffer.from('a'.repeat(1200001)).toString('base64') },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.message, /Split the document/);
});
