const { randomBytes, scrypt, timingSafeEqual, createHash, randomUUID } = require('crypto');
const { promisify } = require('util');
const { query, transaction } = require('./db');
const { isAdmin } = require('./admin-policy');
const derive = promisify(scrypt);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  emailVerified: !!(u.email_verified_at || u.google_sub),
  hasPassword: !!u.password_hash,
  googleAccount: !!u.google_sub,
  role: isAdmin(u) ? 'admin' : 'user',
});
async function passwordHash(password) {
  const salt = secret();
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}
async function verify(password, stored) {
  if (typeof stored !== 'string' || !/^([a-f0-9]{64}):([a-f0-9]{128})$/.test(stored)) return false;
  const [salt, key] = stored.split(':');
  const actual = await derive(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(key, 'hex'));
}
async function session(user, guest, expectedPasswordHash = null) {
  const token = secret();
  // Claim guest history only once; a spent guest identity cannot be reused.
  await transaction(async (client) => {
    const q = (...args) => client.query(...args);
    const locked = await q(
      'SELECT password_hash,suspended_at FROM caleb_users WHERE id=$1 FOR UPDATE',
      [user.id]
    );
    if (locked.rows[0]?.suspended_at)
      throw Object.assign(Error('Account unavailable.'), { status: 403 });
    if (
      !locked.rowCount ||
      (expectedPasswordHash !== null && locked.rows[0].password_hash !== expectedPasswordHash)
    )
      throw Object.assign(Error('Sign-in changed; retry.'), { status: 409 });
    const claim = await q(
      'INSERT INTO caleb_guest_claims(guest_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING guest_id',
      [guest, user.id]
    );
    if (claim.rowCount) {
      await q('UPDATE caleb_conversations SET owner_id=$1 WHERE owner_id=$2', [
        `account:${user.id}`,
        guest,
      ]);
      await q('UPDATE caleb_facts SET owner_id=$1 WHERE owner_id=$2', [
        `account:${user.id}`,
        guest,
      ]);
    }
    await q(
      "INSERT INTO caleb_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 days')",
      [hash(token), user.id]
    );
  });
  return { success: true, token, user: publicUser(user) };
}
async function resolve(token) {
  if (!/^[a-f0-9]{64}$/.test(token || '')) return null;
  const r = await query(
    'SELECT u.* FROM caleb_sessions s JOIN caleb_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.suspended_at IS NULL',
    [hash(token)]
  );
  return r.rows[0] || null;
}
const { GUEST_LIMIT, createGuestQuota } = require('./guest-quota');
const { consumeGuest, guestRemaining } = createGuestQuota(query);
module.exports = {
  hash,
  secret,
  publicUser,
  passwordHash,
  verify,
  session,
  resolve,
  consumeGuest,
  guestRemaining,
  GUEST_LIMIT,
  randomUUID,
};
