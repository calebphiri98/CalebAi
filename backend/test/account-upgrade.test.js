const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbPath = require.resolve('../src/services/db');
const calls = [];
let tokenExists = true,
  allowed = true,
  rateUsed = 1,
  latest = '11111111-1111-4111-8111-111111111111';
const convo = '22222222-2222-4222-8222-222222222222';
const user = '33333333-3333-4333-8333-333333333333';
async function fake(sql, params) {
  calls.push({ sql, params });
  if (sql.includes('INSERT INTO caleb_rate_limits'))
    return { rows: [{ used: rateUsed, retry: 20 }] };
  if (sql.includes('SELECT user_id FROM caleb_account_tokens'))
    return { rowCount: tokenExists ? 1 : 0, rows: tokenExists ? [{ user_id: user }] : [] };
  if (sql.includes('SELECT email,password_hash'))
    return { rowCount: 1, rows: [{ email: 'user@example.com', password_hash: 'hash' }] };
  if (
    sql.includes('DELETE FROM caleb_account_tokens WHERE token_hash') &&
    sql.includes('RETURNING')
  ) {
    const existed = tokenExists;
    tokenExists = false;
    return { rowCount: existed ? 1 : 0, rows: [] };
  }
  if (sql.includes('SELECT id FROM caleb_conversations'))
    return { rowCount: allowed ? 1 : 0, rows: allowed ? [{ id: convo }] : [] };
  if (sql.includes('SELECT id,seq,text FROM caleb_messages'))
    return { rowCount: 1, rows: [{ id: latest, seq: 7, text: 'Original' }] };
  if (sql.includes('SELECT id FROM caleb_messages') && sql.includes("role='user'"))
    return { rowCount: 1, rows: [{ id: latest }] };
  if (sql.includes('INSERT INTO caleb_messages'))
    return {
      rowCount: 1,
      rows: [
        {
          id: 'reply',
          role: 'ai',
          text: 'new answer',
          created_at: new Date(),
          feedback: null,
          stopped: false,
          sources: [],
        },
      ],
    };
  return { rowCount: 0, rows: [] };
}
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { query: fake, transaction: (fn) => fn({ query: fake }) },
};
const security = require('../src/services/account-security');
const auth = require('../src/services/auth');
const memory = require('../src/services/memory.service');
const { createLimiter, oneStream } = require('../src/middleware/security');
test('email links put one-time token in fragment; reject unsafe frontend URL', () => {
  const token = 'a'.repeat(64);
  const u = new URL(security.linkFor('reset', token, 'https://example.com/?old=1'));
  assert.equal(u.search, '');
  assert.equal(u.hash, '#reset_password=' + token);
  assert.throws(() => security.linkFor('verify', token, 'http://example.com'));
  assert(!security.tokenValid('invalid'));
});
test('password reset consumes token, updates password and revokes sessions; replay fails', async () => {
  calls.length = 0;
  tokenExists = true;
  assert.equal(await security.consume('a'.repeat(64), 'reset', 'new-hash'), true);
  assert(calls.some((x) => x.sql.includes('UPDATE caleb_users SET password_hash')));
  assert(calls.some((x) => x.sql.includes('DELETE FROM caleb_sessions')));
  assert.equal(await security.consume('a'.repeat(64), 'reset', 'new-hash'), false);
});
test('verification consumes a token once without changing password', async () => {
  calls.length = 0;
  tokenExists = true;
  assert.equal(await security.consume('b'.repeat(64), 'verify'), true);
  assert(calls.some((x) => x.sql.includes('SET email_verified_at')));
  assert(!calls.some((x) => x.sql.includes('SET password_hash')));
  assert.equal(await security.consume('b'.repeat(64), 'verify'), false);
});
test('public user never includes password hash or OAuth subject', () => {
  const data = auth.publicUser({
    id: user,
    name: 'User',
    email: 'user@example.com',
    password_hash: 'private',
    google_sub: 'sub',
  });
  assert(data.emailVerified && data.hasPassword);
  assert(!('password_hash' in data));
  assert(!('google_sub' in data));
});
test('persistent rate limit returns 429 and Retry-After', async () => {
  rateUsed = 6;
  let status,
    header,
    nextCalled = false;
  const res = {
    set: (k, v) => (header = [k, v]),
    status: (v) => ((status = v), res),
    json: () => {},
  };
  await createLimiter(fake)('test', 5, 60)({ ip: '127.0.0.1' }, res, () => (nextCalled = true));
  assert.equal(status, 429);
  assert.deepEqual(header, ['Retry-After', '20']);
  assert.equal(nextCalled, false);
  rateUsed = 1;
  await createLimiter(fake)('test', 5, 60)({ ip: '127.0.0.1' }, res, () => (nextCalled = true));
  assert(nextCalled);
});
test('parallel streams from same owner are rejected and slot releases after completion', async () => {
  let finish;
  let code;
  const handler = oneStream(() => new Promise((r) => (finish = r)));
  const req = { ownerId: 'test-owner' };
  const res = { status: (s) => ((code = s), res), json: () => {} };
  const first = handler(req, res, () => {});
  await handler(req, res, () => {});
  assert.equal(code, 429);
  finish();
  await first;
  await oneStream(async () => {
    code = 200;
  })(req, res, () => {});
  assert.equal(code, 200);
});
test('latest-message edit prepares without deleting old reply; rejects other owner and stale edit', async () => {
  calls.length = 0;
  allowed = true;
  const prepared = await memory.prepareRegeneration('owner', convo, { id: latest, text: 'Edited' });
  assert.equal(prepared.text, 'Edited');
  assert(!calls.some((x) => x.sql.includes('DELETE FROM caleb_messages')));
  assert.equal(await memory.prepareRegeneration('owner', convo, { id: 'old', text: 'x' }), null);
  allowed = false;
  assert.equal(await memory.prepareRegeneration('other', convo), null);
  allowed = true;
});
test('successful replacement updates prompt and replaces reply; stale latest user blocks write', async () => {
  calls.length = 0;
  const prepared = { id: latest, seq: 7, text: 'Edited' };
  const message = await memory.finishRegeneration('owner', convo, prepared, 'new answer', []);
  assert.equal(message.text, 'new answer');
  assert(calls.some((x) => x.sql.includes('UPDATE caleb_messages SET text')));
  assert(calls.some((x) => x.sql.includes('DELETE FROM caleb_messages')));
  calls.length = 0;
  assert.equal(
    await memory.finishRegeneration(
      'owner',
      convo,
      { id: 'stale', seq: 1, text: 'x' },
      'new answer',
      []
    ),
    null
  );
  assert(!calls.some((x) => x.sql.includes('DELETE FROM caleb_messages')));
});
