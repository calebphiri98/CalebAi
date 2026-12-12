const { query, transaction } = require('./db');
const auth = require('./auth');
const emailValid = (v) =>
  typeof v === 'string' && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const configured = () => {
  if (!process.env.BREVO_API_KEY?.trim() || !emailValid(process.env.EMAIL_FROM?.trim()))
    return false;
  try {
    linkFor('verify', '0'.repeat(64));
    return true;
  } catch {
    return false;
  }
};
const passwordValid = (v) => typeof v === 'string' && v.length >= 8 && v.length <= 128;
const tokenValid = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const expiry = { verify: 24 * 60, reset: 30 };
function linkFor(purpose, token, frontend = process.env.FRONTEND_URL) {
  const url = new URL(frontend);
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('Invalid frontend URL');
  url.search = '';
  url.hash = new URLSearchParams({
    [purpose === 'verify' ? 'verify_email' : 'reset_password']: token,
  }).toString();
  return url.href;
}
async function deliver(user, purpose, token) {
  const link = linkFor(purpose, token);
  const verify = purpose === 'verify';
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY.trim(),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: {
        email: process.env.EMAIL_FROM.trim(),
        name: process.env.EMAIL_FROM_NAME?.trim() || 'Caleb AI',
      },
      to: [{ email: user.email }],
      subject: verify ? 'Verify your Caleb AI email' : 'Reset your Caleb AI password',
      textContent: `${verify ? 'Verify your email address' : 'Reset your password'} using this link:\n${link}\n\nThis link expires in ${expiry[purpose]} minutes and can only be used once. If you did not request this, ignore this email.`,
      tags: [verify ? 'account-verification' : 'password-recovery'],
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    // Do not log request bodies, provider response bodies, email addresses or tokens.
    throw Object.assign(Error('Brevo email request rejected'), { providerStatus: response.status });
  }
}
async function issue(user, purpose) {
  if (!configured()) return false;
  const token = auth.secret();
  const digest = auth.hash(token);
  await transaction(async (c) => {
    await c.query('SELECT id FROM caleb_users WHERE id=$1 FOR UPDATE', [user.id]);
    await c.query('DELETE FROM caleb_account_tokens WHERE user_id=$1 AND purpose=$2', [
      user.id,
      purpose,
    ]);
    await c.query(
      "INSERT INTO caleb_account_tokens(token_hash,user_id,purpose,email,expires_at) VALUES($1,$2,$3,$4,now()+$5*interval '1 minute')",
      [digest, user.id, purpose, user.email, expiry[purpose]]
    );
  });
  try {
    await deliver(user, purpose, token);
    await require('./admin-metrics').operational(`email_${purpose}_accepted`);
    return true;
  } catch (e) {
    await require('./admin-metrics').operational(`email_${purpose}_failed`);
    await query('DELETE FROM caleb_account_tokens WHERE token_hash=$1', [digest]);
    console.warn(
      'Account email delivery failed (Brevo)',
      Number.isInteger(e?.providerStatus) ? `HTTP ${e.providerStatus}` : 'transport error'
    );
    return false;
  }
}
async function consume(token, purpose, newHash) {
  if (!tokenValid(token)) return false;
  return transaction(async (c) => {
    // All token creation/consumption locks the user before touching tokens.
    const match = await c.query(
      'SELECT user_id FROM caleb_account_tokens WHERE token_hash=$1 AND purpose=$2',
      [auth.hash(token), purpose]
    );
    if (!match.rowCount) return false;
    const uid = match.rows[0].user_id;
    const user = await c.query(
      'SELECT email,password_hash FROM caleb_users WHERE id=$1 FOR UPDATE',
      [uid]
    );
    if (!user.rowCount) return false;
    const result = await c.query(
      'DELETE FROM caleb_account_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at>now() AND email=$3 RETURNING user_id',
      [auth.hash(token), purpose, user.rows[0].email]
    );
    if (!result.rowCount) return false;
    if (purpose === 'verify')
      await c.query(
        'UPDATE caleb_users SET email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1',
        [uid]
      );
    else {
      if (!user.rows[0].password_hash) return false;
      await c.query(
        'UPDATE caleb_users SET password_hash=$2,email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1',
        [uid, newHash]
      );
      await c.query('DELETE FROM caleb_sessions WHERE user_id=$1', [uid]);
      await c.query('DELETE FROM caleb_account_tokens WHERE user_id=$1', [uid]);
    }
    return true;
  });
}
module.exports = { configured, emailValid, passwordValid, tokenValid, linkFor, issue, consume };
