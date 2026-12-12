const router = require('express').Router();
const { requireClient } = require('../middleware/client');
const { requireAdmin } = require('../services/admin-policy');
const { query, transaction } = require('../services/db');
const { limit } = require('../middleware/security');
const { configured } = require('../services/account-security');
const { GUEST_LIMIT } = require('../services/guest-quota');
router.use(
  requireClient,
  requireAdmin,
  limit('admin', 90, 60, (req) => req.user.id)
);
router.get('/overview', async (req, res) => {
  const r = await query(`SELECT
 (SELECT count(*)::int FROM caleb_users) AS users,
 (SELECT count(*)::int FROM caleb_users WHERE suspended_at IS NOT NULL) AS suspended,
 (SELECT count(*)::int FROM caleb_conversations) AS conversations,
 (SELECT count(*)::int FROM caleb_messages) AS messages,
 (SELECT count(*)::int FROM caleb_presence WHERE kind='account' AND last_seen>now()-interval '5 minutes') AS active_accounts,
 (SELECT count(*)::int FROM caleb_presence WHERE kind='guest' AND last_seen>now()-interval '5 minutes') AS active_guests,
 (SELECT count(*)::int FROM caleb_shares) AS shares`);
  const usage = await query(
    `SELECT count(*)::int AS requests,count(*) FILTER(WHERE outcome='completed')::int AS completed,count(*) FILTER(WHERE outcome='failed')::int AS failed,count(*) FILTER(WHERE outcome='stopped')::int AS stopped,coalesce(sum(images),0)::int AS images,coalesce(sum(documents),0)::int AS documents,round(avg(duration_ms))::int AS avg_ms,round(avg(first_token_ms))::int AS first_token_ms,count(*) FILTER(WHERE provider_status=429)::int AS provider_429 FROM caleb_ai_metrics WHERE created_at>now()-interval '24 hours'`
  );
  const models = await query(
    `SELECT coalesce(model,'Unknown') AS model,count(*)::int AS requests,count(*) FILTER(WHERE outcome='failed')::int AS failed FROM caleb_ai_metrics WHERE created_at>now()-interval '24 hours' GROUP BY 1 ORDER BY requests DESC LIMIT 20`
  );
  const daily = await query(
    `SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*)::int AS requests,count(*) FILTER(WHERE outcome='failed')::int AS failed FROM caleb_ai_metrics WHERE created_at>now()-interval '7 days' GROUP BY 1 ORDER BY 1`
  );
  const feedback = await query(
    "SELECT feedback,count(*)::int AS count FROM caleb_messages WHERE feedback IN ('up','down','like','dislike') GROUP BY feedback LIMIT 20"
  );
  const operations = await query(
    "SELECT event,sum(total)::bigint::text AS count FROM caleb_operational_metrics WHERE bucket>=date_trunc('hour',now()-interval '23 hours') GROUP BY event"
  );
  const notice = await query('SELECT message FROM caleb_announcement WHERE id=1');
  res.json({
    success: true,
    counts: r.rows[0],
    usage: usage.rows[0],
    models: models.rows,
    daily: daily.rows,
    feedback: feedback.rows,
    operations: operations.rows,
    announcement: notice.rows[0]?.message || '',
    settings: {
      guestLimit: GUEST_LIMIT,
      imagesPerMessage: 20,
      documentsPerMessage: 2,
      geminiConfigured: !!process.env.GEMINI_API_KEY,
      tavilyConfigured: !!process.env.TAVILY_API_KEY,
      emailConfigured: configured(),
      googleConfigured: !!(
        process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET &&
        process.env.GOOGLE_REDIRECT_URI
      ),
    },
  });
});
router.get('/users', async (req, res) => {
  const search = String(req.query.search || '')
    .trim()
    .slice(0, 100);
  const page = Math.max(1, Math.min(10000, parseInt(req.query.page, 10) || 1));
  const r = await query(
    `SELECT id,name,email,role,(email_verified_at IS NOT NULL OR google_sub IS NOT NULL) AS verified,suspended_at FROM caleb_users WHERE strpos(lower(email),lower($1))>0 OR strpos(lower(name),lower($1))>0 OR $1='' ORDER BY email,id LIMIT 26 OFFSET $2`,
    [search, (page - 1) * 25]
  );
  res.json({
    success: true,
    users: r.rows.slice(0, 25).map((u) => ({ ...u, protected: u.role === 'admin' })),
    hasMore: r.rows.length > 25,
    page,
  });
});
router.patch('/users/:id/status', async (req, res) => {
  const { id } = req.params;
  const { suspended } = req.body || {};
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
    typeof suspended !== 'boolean'
  )
    return res.status(400).json({ success: false, message: 'Invalid account or status.' });
  const result = await transaction(async (c) => {
    const r = await c.query('SELECT id,role FROM caleb_users WHERE id=$1 FOR UPDATE', [id]);
    if (!r.rowCount) return 404;
    if (r.rows[0].role === 'admin' || id === req.user.id) return 403;
    await c.query(
      'UPDATE caleb_users SET suspended_at=CASE WHEN $2::boolean THEN COALESCE(suspended_at,now()) ELSE NULL END WHERE id=$1',
      [id, suspended]
    );
    if (suspended) {
      await c.query('DELETE FROM caleb_sessions WHERE user_id=$1', [id]);
      await c.query('DELETE FROM caleb_oauth_codes WHERE user_id=$1', [id]);
    }
    await c.query('INSERT INTO caleb_admin_audit(actor_id,action,target_id) VALUES($1,$2,$3)', [
      req.user.id,
      suspended ? 'suspend_user' : 'reactivate_user',
      id,
    ]);
    return 200;
  });
  if (result !== 200)
    return res.status(result).json({
      success: false,
      message: result === 403 ? 'Administrator account is protected.' : 'Account not found.',
    });
  res.json({ success: true });
});
router.get('/audit', async (req, res) => {
  const r = await query(
    `SELECT a.id::text,a.action,a.created_at,u.email AS actor_email,t.email AS target_email FROM caleb_admin_audit a LEFT JOIN caleb_users u ON u.id=a.actor_id LEFT JOIN caleb_users t ON t.id=a.target_id ORDER BY a.id DESC LIMIT 100`
  );
  res.json({ success: true, events: r.rows });
});
router.patch('/announcement', async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== 'string' || message.length > 500)
    return res.status(400).json({ success: false, message: 'Use at most 500 characters.' });
  await transaction(async (c) => {
    await c.query(
      'INSERT INTO caleb_announcement(id,message) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET message=EXCLUDED.message,updated_at=now()',
      [message.trim()]
    );
    await c.query('INSERT INTO caleb_admin_audit(actor_id,action) VALUES($1,$2)', [
      req.user.id,
      message.trim() ? 'publish_announcement' : 'clear_announcement',
    ]);
  });
  res.json({ success: true });
});
module.exports = router;
