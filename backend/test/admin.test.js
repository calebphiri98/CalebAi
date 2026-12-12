const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isAdmin, requireAdmin } = require('../src/services/admin-policy');
const owner = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@example.com',
  role: 'admin',
  email_verified_at: new Date(),
};
const other = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'user@example.com',
  role: 'user',
  email_verified_at: new Date(),
};
const calls = [];
let target = other;
const dbPath = require.resolve('../src/services/db');
async function fake(sql, params) {
  calls.push({ sql, params });
  if (sql.includes('SELECT id,role FROM caleb_users'))
    return { rowCount: target ? 1 : 0, rows: target ? [target] : [] };
  if (sql.includes('SELECT u.* FROM caleb_sessions')) return { rowCount: 0, rows: [] };
  if (sql.includes('SELECT id,name,email'))
    return {
      rows: [
        {
          id: other.id,
          name: 'User',
          email: other.email,
          role: other.role,
          verified: true,
          suspended_at: null,
        },
      ],
    };
  return { rows: [], rowCount: 0 };
}
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { query: fake, transaction: (handler) => handler({ query: fake }) },
};
const auth = require('../src/services/auth');
const metrics = require('../src/services/admin-metrics');
// Capture route registration without starting an HTTP server or accessing a real database.
const Module = require('node:module'),
  load = Module._load,
  routes = {},
  middleware = [];
const router = {
  use: (...args) => middleware.push(...args),
  get: (path, ...handlers) => {
    routes['GET ' + path] = handlers;
  },
  patch: (path, ...handlers) => {
    routes['PATCH ' + path] = handlers;
  },
};
try {
  Module._load = function (id, ...args) {
    if (id === 'express') return { Router: () => router };
    return load.call(this, id, ...args);
  };
  require('../src/routes/admin.routes');
} finally {
  Module._load = load;
}
function response() {
  return {
    statusCode: 200,
    body: null,
    status(n) {
      this.statusCode = n;
      return this;
    },
    json(d) {
      this.body = d;
      return this;
    },
  };
}
test('admin access requires a stored admin role, verified identity and active account', () => {
  assert(isAdmin(owner));
  assert(isAdmin({ ...owner, email: 'changed@example.com' }));
  assert(!isAdmin({ ...owner, email_verified_at: null }));
  assert(isAdmin({ ...owner, email_verified_at: null, google_sub: 'google-verified' }));
  assert(!isAdmin({ ...owner, suspended_at: new Date() }));
  assert(!isAdmin({ ...owner, role: 'user' }));
  assert(!isAdmin({ ...owner, role: undefined }));
  assert(!isAdmin({ ...owner, role: 'superadmin' }));
  assert(!isAdmin(other));
  assert(!isAdmin(null));
});
test('legacy ADMIN_EMAIL cannot grant privileges or override a stored role', () => {
  const previous = process.env.ADMIN_EMAIL;
  try {
    process.env.ADMIN_EMAIL = other.email;
    assert(!isAdmin(other));
    assert(isAdmin(owner));
    delete process.env.ADMIN_EMAIL;
    assert(isAdmin(owner));
  } finally {
    if (previous === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = previous;
  }
});
test('admin routes register client validation then server-side admin authorization', () => {
  assert.equal(middleware[0], require('../src/middleware/client').requireClient);
  assert.equal(middleware[1], requireAdmin);
  for (const [user, expected] of [
    [null, 401],
    [other, 403],
    [{ ...owner, email_verified_at: null }, 403],
    [{ ...owner, suspended_at: 1 }, 403],
  ]) {
    const r = response();
    requireAdmin({ user }, r, () => assert.fail('unauthorized access'));
    assert.equal(r.statusCode, expected);
  }
  let allowed = false;
  requireAdmin({ user: owner }, response(), () => (allowed = true));
  assert(allowed);
});
test('public account role is computed without exposing authentication secrets', () => {
  const u = auth.publicUser({ ...owner, password_hash: 'secret', google_sub: 'private' });
  assert.equal(u.role, 'admin');
  assert(!('password_hash' in u));
  assert(!('google_sub' in u));
  assert.equal(auth.publicUser(other).role, 'user');
  assert.equal(auth.publicUser({ ...owner, email_verified_at: null }).role, 'user');
  assert.equal(auth.publicUser({ ...owner, role: 'user' }).role, 'user');
});
test('suspension revokes sessions and pending OAuth codes and writes an audit event', async () => {
  calls.length = 0;
  target = other;
  const r = response();
  await routes['PATCH /users/:id/status'][0](
    { user: owner, params: { id: other.id }, body: { suspended: true } },
    r
  );
  assert.equal(r.statusCode, 200);
  for (const phrase of [
    'UPDATE caleb_users SET suspended_at',
    'DELETE FROM caleb_sessions',
    'DELETE FROM caleb_oauth_codes',
    'INSERT INTO caleb_admin_audit',
  ])
    assert(calls.some((x) => x.sql.includes(phrase)));
});
test('protected administrator cannot be suspended and invalid targets are rejected', async () => {
  calls.length = 0;
  target = owner;
  const r = response();
  await routes['PATCH /users/:id/status'][0](
    { user: owner, params: { id: owner.id }, body: { suspended: true } },
    r
  );
  assert.equal(r.statusCode, 403);
  assert(!calls.some((x) => x.sql.startsWith('UPDATE')));
  const invalid = response();
  await routes['PATCH /users/:id/status'][0](
    { user: owner, params: { id: 'bad' }, body: { suspended: 'yes' } },
    invalid
  );
  assert.equal(invalid.statusCode, 400);
});
test('reactivation does not reissue revoked sessions', async () => {
  calls.length = 0;
  target = other;
  const r = response();
  await routes['PATCH /users/:id/status'][0](
    { user: owner, params: { id: other.id }, body: { suspended: false } },
    r
  );
  assert.equal(r.statusCode, 200);
  assert(
    calls.some(
      (x) => x.sql.includes('INSERT INTO caleb_admin_audit') && x.params[1] === 'reactivate_user'
    )
  );
  assert(!calls.some((x) => x.sql.includes('INSERT INTO caleb_sessions')));
});
test('session resolution excludes suspended accounts', async () => {
  calls.length = 0;
  await auth.resolve('a'.repeat(64));
  assert(calls[0].sql.includes('u.suspended_at IS NULL'));
});
test('presence and metrics persist only whitelisted metadata', async () => {
  calls.length = 0;
  await metrics.presence({ ownerId: 'account:' + owner.id, user: owner });
  assert.equal(calls[0].params[0].length, 64);
  assert(!calls[0].params.includes(owner.id));
  await metrics.record({
    kind: 'account',
    outcome: 'completed',
    images: 2,
    documents: 1,
    duration: 30,
    firstToken: 10,
    model: 'mock-model',
    providerStatus: null,
    operation: 'chat',
    prompt: 'private text',
  });
  assert(!JSON.stringify(calls).includes('private text'));
  await metrics.operational('email_reset_accepted');
  assert(calls.at(-1).params.includes('email_reset_accepted'));
  const len = calls.length;
  await metrics.operational('secret payload');
  assert.equal(calls.length, len);
});
test('user search uses parameters and returns only account-management metadata', async () => {
  calls.length = 0;
  const r = response();
  await routes['GET /users'][0]({ query: { search: "' OR 1=1 --", page: 1 } }, r);
  assert.equal(r.body.users.length, 1);
  assert(!calls[0].sql.includes("' OR 1=1 --"));
  assert.equal(calls[0].params[0], "' OR 1=1 --");
  assert(!('password_hash' in r.body.users[0]));
});
test('announcement validation rejects oversized input and audits publishing', async () => {
  calls.length = 0;
  const invalid = response();
  await routes['PATCH /announcement'][0](
    { body: { message: 'x'.repeat(501) }, user: owner },
    invalid
  );
  assert.equal(invalid.statusCode, 400);
  assert.equal(calls.length, 0);
  const r = response();
  await routes['PATCH /announcement'][0](
    { body: { message: '  Maintenance notice  ' }, user: owner },
    r
  );
  assert.equal(r.statusCode, 200);
  assert(calls.some((x) => x.params.includes('Maintenance notice')));
  assert(calls.some((x) => x.params.includes('publish_announcement')));
});

test('a different administrator is also protected from suspension', async () => {
  calls.length = 0;
  target = { ...other, role: 'admin' };
  const r = response();
  await routes['PATCH /users/:id/status'][0](
    { user: owner, params: { id: other.id }, body: { suspended: true } },
    r
  );
  assert.equal(r.statusCode, 403);
  assert(!calls.some((x) => x.sql.startsWith('UPDATE')));
  target = other;
});
test('session lookup uses the current database row rather than a cached token role', async () => {
  calls.length = 0;
  await auth.resolve('b'.repeat(64));
  assert(calls[0].sql.includes('SELECT u.* FROM caleb_sessions'));
});
test('schema defaults new roles to user and constrains stored roles; registrations omit role', () => {
  const fs = require('node:fs');
  const schema = fs.readFileSync(require.resolve('../src/services/db'), 'utf8');
  assert(schema.includes("ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user'"));
  assert(schema.includes("CHECK (role IN ('user','admin'))"));
  const routes = fs.readFileSync(require.resolve('../src/routes/auth.routes'), 'utf8');
  const inserts = [...routes.matchAll(/INSERT INTO caleb_users\(([^)]+)\)/g)];
  assert.equal(inserts.length, 2);
  for (const insert of inserts)
    assert(
      !insert[1]
        .split(',')
        .map((s) => s.trim())
        .includes('role')
    );
});
