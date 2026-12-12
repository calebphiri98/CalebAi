const net = require('net');

if (typeof net.setDefaultAutoSelectFamilyAttemptTimeout === 'function') {
  net.setDefaultAutoSelectFamilyAttemptTimeout(8000);
}

const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 30000,
});

pool.on('error', (error) => {
  console.error('Database pool error:', error.message);
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS caleb_users(id UUID PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT, google_sub TEXT UNIQUE);
ALTER TABLE caleb_users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
UPDATE caleb_users SET email_verified_at=now() WHERE google_sub IS NOT NULL AND email_verified_at IS NULL;
ALTER TABLE caleb_users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
-- Persist roles without changing existing credentials or granting admin automatically.
ALTER TABLE caleb_users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE caleb_users ALTER COLUMN role SET DEFAULT 'user';
UPDATE caleb_users SET role='user' WHERE role IS NULL;
ALTER TABLE caleb_users ALTER COLUMN role SET NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'caleb_users'::regclass
          AND conname = 'caleb_users_role_check'
    ) THEN
        ALTER TABLE caleb_users ADD CONSTRAINT caleb_users_role_check
            CHECK (role IN ('user','admin'));
    END IF;
END;
$$;
CREATE TABLE IF NOT EXISTS caleb_presence(actor_hash TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('account','guest')),last_seen TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS caleb_presence_seen_idx ON caleb_presence(last_seen);
CREATE TABLE IF NOT EXISTS caleb_ai_metrics(id BIGSERIAL PRIMARY KEY,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),kind TEXT NOT NULL,outcome TEXT NOT NULL,images INT NOT NULL,documents INT NOT NULL,duration_ms INT NOT NULL,first_token_ms INT,model TEXT,provider_status INT,operation TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS caleb_ai_metrics_created_idx ON caleb_ai_metrics(created_at);
CREATE TABLE IF NOT EXISTS caleb_operational_metrics(bucket TIMESTAMPTZ NOT NULL,event TEXT NOT NULL,total BIGINT NOT NULL DEFAULT 0,PRIMARY KEY(bucket,event));
CREATE TABLE IF NOT EXISTS caleb_admin_audit(id BIGSERIAL PRIMARY KEY,actor_id UUID NOT NULL,action TEXT NOT NULL,target_id UUID,created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS caleb_announcement(id INT PRIMARY KEY CHECK(id=1),message TEXT NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS caleb_account_tokens(token_hash TEXT PRIMARY KEY,user_id UUID NOT NULL REFERENCES caleb_users(id) ON DELETE CASCADE,purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),email TEXT NOT NULL,expires_at TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS caleb_account_tokens_user_idx ON caleb_account_tokens(user_id,purpose);
CREATE TABLE IF NOT EXISTS caleb_rate_limits(key TEXT PRIMARY KEY,used INT NOT NULL,expires_at TIMESTAMPTZ NOT NULL);
CREATE INDEX IF NOT EXISTS caleb_rate_limits_expiry_idx ON caleb_rate_limits(expires_at);
CREATE TABLE IF NOT EXISTS caleb_sessions(token_hash TEXT PRIMARY KEY, user_id UUID REFERENCES caleb_users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS caleb_guest_usage(guest_id TEXT PRIMARY KEY, used INT NOT NULL, window_started_at TIMESTAMPTZ NOT NULL DEFAULT now());
-- Give existing guest identities a fresh allowance without deleting history or accounts.
ALTER TABLE caleb_guest_usage ADD COLUMN IF NOT EXISTS window_started_at TIMESTAMPTZ NOT NULL DEFAULT (now() - interval '24 hours');
ALTER TABLE caleb_guest_usage ALTER COLUMN window_started_at SET DEFAULT now();
CREATE TABLE IF NOT EXISTS caleb_guest_claims(guest_id TEXT PRIMARY KEY, user_id UUID REFERENCES caleb_users(id));
CREATE TABLE IF NOT EXISTS caleb_oauth_states(state_hash TEXT PRIMARY KEY, guest_id TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS caleb_oauth_codes(code_hash TEXT PRIMARY KEY, guest_id TEXT NOT NULL, user_id UUID NOT NULL, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS caleb_shares(token TEXT PRIMARY KEY, conversation_id UUID NOT NULL, owner_id TEXT NOT NULL, snapshot JSONB NOT NULL, created_at TIMESTAMPTZ DEFAULT now());

CREATE TABLE IF NOT EXISTS caleb_conversations (
    id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caleb_conversations_owner_idx
    ON caleb_conversations (owner_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS caleb_messages (
    seq BIGSERIAL PRIMARY KEY,
    id UUID NOT NULL UNIQUE,
    conversation_id UUID NOT NULL REFERENCES caleb_conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    feedback TEXT,
    sources JSONB,
    stopped BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caleb_messages_conversation_idx
    ON caleb_messages (conversation_id, seq);
CREATE TABLE IF NOT EXISTS caleb_facts (
    seq BIGSERIAL PRIMARY KEY,
    id UUID NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caleb_facts_owner_idx
    ON caleb_facts (owner_id, seq);
CREATE TABLE IF NOT EXISTS caleb_message_images (
    id UUID PRIMARY KEY,
    message_id UUID NOT NULL REFERENCES caleb_messages(id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL,
    data BYTEA NOT NULL,
    thumb TEXT NOT NULL,
    position INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS caleb_message_images_message_idx
    ON caleb_message_images (message_id, position);
CREATE TABLE IF NOT EXISTS caleb_message_documents (
    id UUID PRIMARY KEY,
    message_id UUID NOT NULL REFERENCES caleb_messages(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INT NOT NULL,
    data BYTEA,
    content TEXT,
    truncated BOOLEAN NOT NULL DEFAULT false,
    position INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS caleb_message_documents_message_idx
    ON caleb_message_documents (message_id, position);
`;

let schemaReady = null;

const ensureSchema = () => {
  if (!schemaReady) {
    schemaReady = pool.query(SCHEMA).catch((error) => {
      schemaReady = null;
      throw error;
    });
  }

  return schemaReady;
};

const query = async (text, params) => {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is missing');
  }

  await ensureSchema();

  return pool.query(text, params);
};

const transaction = async (handler) => {
  await ensureSchema();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await handler(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
};
module.exports = { query, transaction };
