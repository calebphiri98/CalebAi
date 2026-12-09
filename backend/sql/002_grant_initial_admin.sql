-- Run the SELECT alone first; check that the email belongs to your verified account.
SELECT id, name, email, role,
       (email_verified_at IS NOT NULL OR google_sub IS NOT NULL) AS verified,
       (suspended_at IS NOT NULL) AS suspended
FROM caleb_users WHERE email = 'calebphiri98@gmail.com';

-- Only run this UPDATE after confirming the selected account is yours.
-- The SQL never creates an account or bypasses verification.
UPDATE caleb_users SET role = 'admin'
WHERE email = 'calebphiri98@gmail.com'
  AND (email_verified_at IS NOT NULL OR google_sub IS NOT NULL)
  AND suspended_at IS NULL
RETURNING id, name, email, role;
