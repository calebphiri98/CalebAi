const { query } = require('./db');
const { createHash } = require('node:crypto');
const digest = (s) => createHash('sha256').update(s).digest('hex');
// No prompts, replies, attachments, tokens, IPs or email addresses are stored here.
async function presence(req) {
  const kind = req.user ? 'account' : 'guest';
  await query(
    `INSERT INTO caleb_presence(actor_hash,kind,last_seen) VALUES($1,$2,now()) ON CONFLICT(actor_hash) DO UPDATE SET last_seen=now() WHERE caleb_presence.last_seen<now()-interval '45 seconds'`,
    [digest(req.ownerId), kind]
  );
}
async function record({
  kind,
  outcome,
  images,
  documents,
  duration,
  firstToken,
  model,
  providerStatus,
  operation,
}) {
  try {
    await query(
      `INSERT INTO caleb_ai_metrics(kind,outcome,images,documents,duration_ms,first_token_ms,model,provider_status,operation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [kind, outcome, images, documents, duration, firstToken, model, providerStatus, operation]
    );
  } catch {
    console.warn('AI metrics write failed');
  }
}
async function operational(event) {
  if (
    ![
      'email_verify_accepted',
      'email_reset_accepted',
      'email_verify_failed',
      'email_reset_failed',
      'login_failed',
      'rate_limited',
    ].includes(event)
  )
    return;
  try {
    await query(
      `INSERT INTO caleb_operational_metrics(bucket,event,total) VALUES(date_trunc('hour',now()),$1,1) ON CONFLICT(bucket,event) DO UPDATE SET total=caleb_operational_metrics.total+1`,
      [event]
    );
  } catch {
    console.warn('Operational metrics write failed');
  }
}
module.exports = { presence, record, operational };
