const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GUEST_LIMIT, createGuestQuota } = require('../src/services/guest-quota');

test('quota is 15 and the database receives an atomic expiry-aware upsert', async () => {
  const calls = [];
  const quota = createGuestQuota(async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [{ used: 15 }] };
  });
  assert.equal(GUEST_LIMIT, 15);
  assert.equal(await quota.consumeGuest('test-guest'), 15);
  assert.deepEqual(calls[0].params, ['test-guest', 15]);
  assert.match(calls[0].sql, /ON CONFLICT[\s\S]*DO UPDATE/);
  assert.match(calls[0].sql, /interval '24 hours'/);
  assert.match(calls[0].sql, /OR caleb_guest_usage.used < \$2/);
});
test('exhausted quota returns null; absent or expired usage allows 15', async () => {
  const empty = createGuestQuota(async () => ({ rows: [] }));
  assert.equal(await empty.consumeGuest('guest'), null);
  assert.equal(await empty.guestRemaining('guest'), 15);
  const expired = createGuestQuota(async (sql) => {
    assert.match(sql, /THEN 0 ELSE used/);
    return { rows: [{ used: 0 }] };
  });
  assert.equal(await expired.guestRemaining('guest'), 15);
  const used = createGuestQuota(async () => ({ rows: [{ used: 15 }] }));
  assert.equal(await used.guestRemaining('guest'), 0);
});
