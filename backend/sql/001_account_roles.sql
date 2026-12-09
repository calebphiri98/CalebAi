BEGIN;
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
COMMIT;
