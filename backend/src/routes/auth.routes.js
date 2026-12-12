const express = require('express');
const auth = require('../services/auth');
const { query } = require('../services/db');
const { requireClient, CLIENT_ID_PATTERN } = require('../middleware/client');
const router = express.Router();
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const { limit, requireAccount } = require('../middleware/security');
const security = require('../services/account-security');
const throttle = limit('auth', 30, 600);
const emailThrottle = (scope) =>
  limit(scope, 3, 3600, (req) =>
    String(req.body?.email || '')
      .trim()
      .toLowerCase()
  );
const accountThrottle = (scope) => limit(scope, 4, 3600, (req) => req.user.id);
const recoveryResponse = 'If an eligible account exists, a password recovery email will be sent.';
const guest = (req) => {
  const id = req.get('x-client-id');
  return CLIENT_ID_PATTERN.test(id || '') ? id : null;
};
router.post('/register', throttle, emailThrottle('register'), async (req, res) => {
  const id = guest(req),
    email = String(req.body?.email || '')
      .trim()
      .toLowerCase(),
    name = String(req.body?.name || '').trim(),
    password = String(req.body?.password || '');
  if (
    !id ||
    !name ||
    name.length > 100 ||
    !security.emailValid(email) ||
    !security.passwordValid(password)
  )
    return fail(res, 400, 'Enter a name, valid email and password of 8–128 characters.');
  const r = await query(
    'INSERT INTO caleb_users(id,name,email,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING *',
    [auth.randomUUID(), name, email, await auth.passwordHash(password)]
  );
  if (!r.rowCount) return fail(res, 409, 'An account already exists. Sign in instead.');
  const data = await auth.session(r.rows[0], id);
  data.verificationSent = await security.issue(r.rows[0], 'verify');
  data.emailEnabled = security.configured();
  res.json(data);
});
router.post(
  '/login',
  throttle,
  limit('login-email', 10, 900, (req) =>
    String(req.body?.email || '')
      .trim()
      .toLowerCase()
  ),
  async (req, res) => {
    const id = guest(req),
      password = String(req.body?.password || '');
    if (!id || password.length > 128) return fail(res, 400, 'Invalid login.');
    const r = await query('SELECT * FROM caleb_users WHERE email=$1', [
      String(req.body?.email || '')
        .trim()
        .toLowerCase(),
    ]);
    if (
      !r.rowCount ||
      r.rows[0].suspended_at ||
      !(await auth.verify(password, r.rows[0].password_hash))
    ) {
      await require('../services/admin-metrics').operational('login_failed');
      return fail(res, 401, 'Invalid email or password.');
    }
    res.json(await auth.session(r.rows[0], id, r.rows[0].password_hash));
  }
);
router.get('/me', requireClient, async (req, res) =>
  res.json({
    success: true,
    user: req.user ? auth.publicUser(req.user) : null,
    remaining: req.user ? null : await auth.guestRemaining(req.guestId),
    emailEnabled: security.configured(),
    googleEnabled: !!(
      process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      process.env.GOOGLE_REDIRECT_URI &&
      process.env.FRONTEND_URL
    ),
  })
);
router.post('/logout', requireClient, async (req, res) => {
  if (req.user)
    await query('DELETE FROM caleb_sessions WHERE token_hash=$1', [
      auth.hash(req.get('authorization').replace(/^Bearer /i, '')),
    ]);
  res.json({ success: true });
});
// Account recovery: generic response avoids disclosing which addresses exist.
router.post('/forgot-password', throttle, emailThrottle('forgot'), async (req, res) => {
  if (!security.configured())
    return fail(res, 503, 'Password recovery email is not configured yet.');
  const email = String(req.body?.email || '')
    .trim()
    .toLowerCase();
  if (!security.emailValid(email)) return fail(res, 400, 'Enter a valid email address.');
  const r = await query('SELECT * FROM caleb_users WHERE email=$1 AND password_hash IS NOT NULL', [
    email,
  ]);
  // Respond independently of provider latency/account presence; no token or account detail is returned.
  if (r.rowCount)
    security.issue(r.rows[0], 'reset').catch(() => console.warn('Recovery email failed'));
  res.json({ success: true, message: recoveryResponse });
});
router.post('/reset-password', throttle, async (req, res) => {
  const { token, password } = req.body || {};
  if (!security.tokenValid(token) || !security.passwordValid(password))
    return fail(res, 400, 'Enter a valid recovery link and a password of 8–128 characters.');
  if (!(await security.consume(token, 'reset', await auth.passwordHash(password))))
    return fail(res, 400, 'This recovery link is invalid or has expired. Request another one.');
  res.json({ success: true, message: 'Password updated. Sign in with your new password.' });
});
router.post('/verify-email', throttle, async (req, res) => {
  if (!(await security.consume(req.body?.token, 'verify')))
    return fail(
      res,
      400,
      'This verification link is invalid or expired. Request another one in Settings.'
    );
  res.json({ success: true, message: 'Email verified successfully.' });
});
router.post(
  '/resend-verification',
  requireClient,
  requireAccount,
  accountThrottle('verify'),
  async (req, res) => {
    if (req.user.email_verified_at || req.user.google_sub)
      return res.json({ success: true, message: 'Email already verified.' });
    if (!(await security.issue(req.user, 'verify')))
      return fail(res, 503, 'Verification email could not be sent. Try again later.');
    res.json({ success: true, message: 'Verification email sent. Check your inbox.' });
  }
);
router.patch(
  '/profile',
  requireClient,
  requireAccount,
  accountThrottle('profile'),
  async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body?.name.trim() : '';
    if (!name || name.length > 100) return fail(res, 400, 'Enter a name of 1–100 characters.');
    const r = await query('UPDATE caleb_users SET name=$2 WHERE id=$1 RETURNING *', [
      req.user.id,
      name,
    ]);
    res.json({ success: true, user: auth.publicUser(r.rows[0]) });
  }
);
router.post(
  '/change-password',
  requireClient,
  requireAccount,
  accountThrottle('password'),
  async (req, res) => {
    const { currentPassword, password } = req.body || {};
    if (
      !security.passwordValid(password) ||
      typeof currentPassword !== 'string' ||
      currentPassword.length > 128
    )
      return fail(res, 400, 'Enter your current password and a new password of 8–128 characters.');
    if (!req.user.password_hash)
      return fail(res, 400, 'This account uses Google sign-in. Manage its password with Google.');
    if (!(await auth.verify(currentPassword, req.user.password_hash)))
      return fail(res, 401, 'Current password is incorrect.');
    const { transaction } = require('../services/db');
    const newHash = await auth.passwordHash(password);
    const current = auth.hash(req.get('authorization').replace(/^Bearer /i, ''));
    const changed = await transaction(async (c) => {
      const r = await c.query(
        'UPDATE caleb_users SET password_hash=$3 WHERE id=$1 AND password_hash=$2 RETURNING id',
        [req.user.id, req.user.password_hash, newHash]
      );
      if (!r.rowCount) return false;
      await c.query('DELETE FROM caleb_sessions WHERE user_id=$1 AND token_hash<>$2', [
        req.user.id,
        current,
      ]);
      await c.query('DELETE FROM caleb_account_tokens WHERE user_id=$1 AND purpose=$2', [
        req.user.id,
        'reset',
      ]);
      return true;
    });
    if (!changed) return fail(res, 409, 'Password changed elsewhere. Sign in again.');
    res.json({ success: true, message: 'Password updated. Other sessions signed out.' });
  }
);
router.post(
  '/logout-others',
  requireClient,
  requireAccount,
  accountThrottle('sessions'),
  async (req, res) => {
    await query('DELETE FROM caleb_sessions WHERE user_id=$1 AND token_hash<>$2', [
      req.user.id,
      auth.hash(req.get('authorization').replace(/^Bearer /i, '')),
    ]);
    res.json({ success: true, message: 'Other sessions signed out.' });
  }
);
// OAuth authorization-code flow. Callback stores a one-time exchange code, never the session in the URL.
router.post('/google/start', throttle, async (req, res) => {
  const id = guest(req);
  if (
    !id ||
    !process.env.GOOGLE_CLIENT_ID ||
    !process.env.GOOGLE_CLIENT_SECRET ||
    !process.env.GOOGLE_REDIRECT_URI ||
    !process.env.FRONTEND_URL
  )
    return fail(res, 503, 'Google sign-in is not configured.');
  const state = auth.secret();
  await query("INSERT INTO caleb_oauth_states VALUES($1,$2,now()+interval '10 minutes')", [
    auth.hash(state),
    id,
  ]);
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: process.env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  res.json({ success: true, url: url.href });
});
router.get('/google/callback', async (req, res) => {
  const front = new URL(process.env.FRONTEND_URL || 'http://localhost:5173');
  try {
    const state = String(req.query.state || '');
    const s = await query(
      'DELETE FROM caleb_oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING guest_id',
      [auth.hash(state)]
    );
    if (!s.rowCount || !req.query.code) throw Error('Invalid OAuth state');
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        code: String(req.query.code),
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(20000),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.access_token) throw Error('Google token exchange failed');
    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(20000),
    });
    const info = await infoRes.json();
    if (!infoRes.ok || !info.email_verified || !info.sub || !info.email)
      throw Error('Unverified Google account');
    const email = info.email.toLowerCase();
    let r = await query('SELECT * FROM caleb_users WHERE google_sub=$1', [info.sub]);
    if (!r.rowCount) {
      r = await query(
        'INSERT INTO caleb_users(id,name,email,google_sub,email_verified_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(email) DO NOTHING RETURNING *',
        [auth.randomUUID(), String(info.name || email).slice(0, 100), email, info.sub]
      );
    }
    if (!r.rowCount || r.rows[0].suspended_at)
      throw Error('Account unavailable or email already registered');
    const code = auth.secret();
    await query(
      "INSERT INTO caleb_oauth_codes(code_hash,guest_id,user_id,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes')",
      [auth.hash(code), s.rows[0].guest_id, r.rows[0].id]
    );
    front.searchParams.set('google_code', code);
  } catch (e) {
    console.error('Google sign-in:', e.message);
    front.searchParams.set(
      'auth_error',
      'Google sign-in failed. If you already registered with a password, use that method.'
    );
  }
  res.redirect(front.href);
});
router.post('/google/exchange', throttle, async (req, res) => {
  const id = guest(req);
  const r = await query(
    'DELETE FROM caleb_oauth_codes WHERE code_hash=$1 AND guest_id=$2 AND expires_at>now() RETURNING user_id',
    [auth.hash(String(req.body?.code || '')), id]
  );
  if (!r.rowCount) return fail(res, 401, 'Google sign-in expired. Try again.');
  const u = await query('SELECT * FROM caleb_users WHERE id=$1', [r.rows[0].user_id]);
  res.json(await auth.session(u.rows[0], id));
});
module.exports = router;
