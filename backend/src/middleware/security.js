const { query } = require('../services/db');
const { createHash } = require('node:crypto');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const fail = (res, status, message, code) =>
  res.status(status).json({ success: false, message, code });
// Cheap pre-body limit, bounded in memory. Persistent limits below protect sensitive operations.
const buckets = new Map();
function localLimit(req, res, next) {
  const now = Date.now(),
    key = req.ip || 'unknown';
  if (buckets.size >= 10000) {
    for (const [k, v] of buckets) if (v.until <= now) buckets.delete(k);
    if (buckets.size >= 10000 && !buckets.has(key))
      return fail(res, 503, 'Server is busy. Try again shortly.');
  }
  let value = buckets.get(key);
  if (!value || value.until <= now) value = { count: 0, until: now + 60000 };
  value.count++;
  buckets.set(key, value);
  if (value.count > 240) {
    res.set('Retry-After', String(Math.ceil((value.until - now) / 1000)));
    return fail(res, 429, 'Too many requests. Try again shortly.');
  }
  next();
}
function createLimiter(runQuery) {
  return (scope, max, seconds, identity = (req) => req.ip || 'unknown') =>
    async (req, res, next) => {
      try {
        const key = digest(`${scope}:${identity(req)}`);
        const r = await runQuery(
          `INSERT INTO caleb_rate_limits(key,used,expires_at) VALUES($1,1,now()+$2*interval '1 second') ON CONFLICT(key) DO UPDATE SET used=CASE WHEN caleb_rate_limits.expires_at<=now() THEN 1 ELSE LEAST(caleb_rate_limits.used+1,$3+1) END,expires_at=CASE WHEN caleb_rate_limits.expires_at<=now() THEN now()+$2*interval '1 second' ELSE caleb_rate_limits.expires_at END RETURNING used, GREATEST(1,ceil(extract(epoch FROM expires_at-now())))::int AS retry`,
          [key, seconds, max]
        );
        if (r.rows[0].used > max) {
          await require('../services/admin-metrics').operational('rate_limited');
          res.set('Retry-After', String(r.rows[0].retry));
          return fail(res, 429, 'Too many requests. Please try again later.', 'RATE_LIMIT');
        }
        next();
      } catch (e) {
        next(e);
      }
    };
}
const limit = createLimiter(query);
const requireAccount = (req, res, next) =>
  req.user ? next() : fail(res, 401, 'Sign in first.', 'LOGIN_REQUIRED');
const active = new Set();
const MAX_ACTIVE = Math.max(1, Math.min(32, Number(process.env.MAX_ACTIVE_AI_REQUESTS) || 8));
let receiving = 0;
function bodyGate(req, res, next) {
  if (req.method !== 'POST') return next();
  if (!/^[A-Za-z0-9-]{16,64}$/.test(req.get('x-client-id') || ''))
    return fail(res, 400, 'Missing or invalid client id');
  if (receiving >= MAX_ACTIVE)
    return fail(res, 429, 'Caleb AI is busy. Try again shortly.', 'RATE_LIMIT');
  receiving++;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      receiving--;
    }
  };
  res.once('finish', release);
  res.once('close', release);
  next();
}
function oneStream(handler) {
  return async (req, res, next) => {
    const key = req.ownerId;
    if (active.has(key) || active.size >= MAX_ACTIVE)
      return fail(
        res,
        429,
        'A response is already in progress or Caleb AI is busy. Try again shortly.',
        'RATE_LIMIT'
      );
    active.add(key);
    try {
      await handler(req, res);
    } catch (e) {
      next(e);
    } finally {
      active.delete(key);
    }
  };
}
function headers(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), geolocation=()',
    'Cache-Control': 'no-store',
  });
  next();
}
module.exports = { localLimit, createLimiter, limit, requireAccount, oneStream, headers, bodyGate };
