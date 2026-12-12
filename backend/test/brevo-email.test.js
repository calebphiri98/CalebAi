const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const dbPath = require.resolve('../src/services/db');
const calls = [];
const fake = async (sql, params) => {
  calls.push({ sql, params });
  return { rowCount: 1, rows: [] };
};
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { query: fake, transaction: (fn) => fn({ query: fake }) },
};
const security = require('../src/services/account-security');
const user = { id: 'test-user', email: 'recipient@example.com' };
const originalFetch = global.fetch;
const keys = ['BREVO_API_KEY', 'EMAIL_FROM', 'EMAIL_FROM_NAME', 'FRONTEND_URL', 'RESEND_API_KEY'];
const originalEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
function configure() {
  calls.length = 0;
  process.env.BREVO_API_KEY = 'fake-brevo-key';
  process.env.EMAIL_FROM = 'sender@example.com';
  process.env.EMAIL_FROM_NAME = 'Caleb AI';
  process.env.FRONTEND_URL = 'https://calebai.vercel.app';
}
afterEach(() => {
  global.fetch = originalFetch;
  for (const k of keys) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});
test('Brevo requires its own key, a plain sender address and a safe frontend URL', async () => {
  configure();
  assert.equal(security.configured(), true);
  delete process.env.BREVO_API_KEY;
  process.env.RESEND_API_KEY = 'old-key';
  assert.equal(security.configured(), false);
  assert.equal(await security.issue(user, 'verify'), false);
  assert.equal(calls.length, 0);
  configure();
  process.env.EMAIL_FROM = 'Caleb AI <sender@example.com>';
  assert.equal(security.configured(), false);
  configure();
  process.env.FRONTEND_URL = 'http://unsafe.example.com';
  assert.equal(security.configured(), false);
});
for (const purpose of ['verify', 'reset'])
  test(`Brevo ${purpose} email uses correct endpoint, headers, sender, recipient and hashed token`, async () => {
    configure();
    let captured;
    global.fetch = async (url, options) => {
      captured = { url, options };
      return { ok: true, status: 201 };
    };
    assert.equal(await security.issue(user, purpose), true);
    assert.equal(captured.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(captured.options.method, 'POST');
    assert.equal(captured.options.headers['api-key'], 'fake-brevo-key');
    assert.ok(!('Authorization' in captured.options.headers));
    const body = JSON.parse(captured.options.body);
    assert.deepEqual(body.sender, { email: 'sender@example.com', name: 'Caleb AI' });
    assert.deepEqual(body.to, [{ email: user.email }]);
    assert.equal(
      body.subject,
      purpose === 'verify' ? 'Verify your Caleb AI email' : 'Reset your Caleb AI password'
    );
    const key = purpose === 'verify' ? 'verify_email' : 'reset_password';
    const match = body.textContent.match(
      new RegExp(`https://calebai\\.vercel\\.app/#${key}=([a-f0-9]{64})`)
    );
    assert.ok(match);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO caleb_account_tokens'));
    assert.equal(insert.params[0], createHash('sha256').update(match[1]).digest('hex'));
    assert.equal(insert.params[4], purpose === 'verify' ? 1440 : 30);
    assert.ok(!JSON.stringify(calls).includes(match[1]));
  });
test('provider rejection removes unused token and does not report successful delivery', async () => {
  configure();
  global.fetch = async () => ({ ok: false, status: 403 });
  assert.equal(await security.issue(user, 'reset'), false);
  const insert = calls.find((c) => c.sql.includes('INSERT INTO caleb_account_tokens'));
  assert.ok(
    calls.some(
      (c) =>
        c.sql === 'DELETE FROM caleb_account_tokens WHERE token_hash=$1' &&
        c.params[0] === insert.params[0]
    )
  );
});
test('transport failure cleans up token without exposing provider error details', async () => {
  configure();
  global.fetch = async () => {
    throw Error('simulated private error');
  };
  assert.equal(await security.issue(user, 'verify'), false);
  assert.ok(calls.some((c) => c.sql === 'DELETE FROM caleb_account_tokens WHERE token_hash=$1'));
});
