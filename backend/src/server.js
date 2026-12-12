require('dotenv').config();
const express = require('express');
const cors = require('cors');
const aiRoutes = require('./routes/ai.routes.js');

const app = express();
const PORT = process.env.PORT || 5000;

const security = require('./middleware/security');
app.disable('x-powered-by');
const hops = Number(process.env.TRUST_PROXY_HOPS || 0);
if (Number.isInteger(hops) && hops >= 0 && hops <= 3) app.set('trust proxy', hops);
const allowed = new Set(
  [
    process.env.FRONTEND_URL || 'http://localhost:5173',
    ...(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  ].map((x) => new URL(x).origin)
);
app.use(security.headers);
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || allowed.has(origin)),
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Id'],
    exposedHeaders: ['Retry-After'],
  })
);
app.use(security.localLimit);
app.use('/api/auth', express.json({ limit: '32kb' }));
app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api/admin', express.json({ limit: '16kb' }));
app.use('/api/admin', require('./routes/admin.routes'));
app.use('/api/activity', require('./routes/activity.routes'));
app.use('/api/chat/stream', security.bodyGate);
app.use(express.json({ limit: '85mb' }));
app.use('/api', aiRoutes);
app.use((err, req, res, next) => {
  console.error('Request error:', err.code || err.status || 'internal');
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({
    success: false,
    message:
      err.status === 413
        ? 'Attachments exceed the request limit.'
        : 'Request failed. Please try again.',
  });
});

app.get('/', (req, res) => {
  res.send('Caleb AI Backend is running.');
});

app.listen(PORT, () => {
  console.log(`Caleb AI backend running on http://localhost:${PORT}`);
});
// Remove expired short-lived security records periodically (no user data deletion).
const cleanup = setInterval(async () => {
  try {
    const { query } = require('./services/db');
    for (const table of [
      'caleb_rate_limits',
      'caleb_account_tokens',
      'caleb_oauth_states',
      'caleb_oauth_codes',
      'caleb_sessions',
    ])
      await query(`DELETE FROM ${table} WHERE expires_at<=now()`);
    await query("DELETE FROM caleb_presence WHERE last_seen<now()-interval '24 hours'");
    await query("DELETE FROM caleb_ai_metrics WHERE created_at<now()-interval '90 days'");
    await query("DELETE FROM caleb_operational_metrics WHERE bucket<now()-interval '90 days'");
  } catch {
    console.warn('Security cleanup failed');
  }
}, 3600000);
cleanup.unref();
