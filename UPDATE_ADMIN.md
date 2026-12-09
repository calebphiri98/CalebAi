# Caleb AI — Administration upgrade

Applies on top of the December Account Security/PWA patch and the Brevo patch. No dependency changes. Only changed/new files are packaged. The installer checks baseline hashes (LF/CRLF normalized) before copying, backs up the local source and checks installed file hashes. It does not edit the actual `.env` or the Neon database. Back up Neon separately before the first authenticated request: the backend creates additive tables and a nullable suspension column automatically. No old records are intentionally removed; new telemetry has its own retention period.

## Enable administrators using PostgreSQL roles

The `caleb_users.role` column is the single source of authorization. It defaults to `user` and accepts only `user` or `admin`. No account is promoted by the migration. `ADMIN_EMAIL` is obsolete; remove it from backend/.env and Render. Never expose a general role-editing endpoint to users.

After applying the database-role patch, back up Neon and run `backend/sql/001_account_roles.sql` in the Neon SQL Editor (or allow the backend's additive schema initializer to apply the same migration). Run the SELECT in `backend/sql/002_grant_initial_admin.sql` and check that it identifies your intended verified, unsuspended existing account. Run the UPDATE separately only after confirming ownership. It grants the role to `calebphiri98@gmail.com` without creating an account. If no row is returned, do not manually mark an email verified; verify ownership through the normal account flow. If the existing account was created with a password, use that method (the Google OAuth code does not automatically link password accounts). Demote through Neon by setting the role to `user`. No public self-promotion or role changes in profile settings. Administrator privileges also require verified email or verified Google identity and an unsuspended account. The backend reads the current database user on every authenticated request. Log out and back in to refresh the UI. Any account with `role='admin'` is protected from dashboard suspension; direct role changes require trusted database access.

After starting the backend and frontend, sign in and click Admin in the chat header. Return via Back to chat. The UI follows the current theme and is responsive; admin endpoints independently require a valid session and administrator role. No private chat text, images, files, tokens or passwords appear in admin APIs.

## Modules

- Overview: stored account/conversation/message counts, suspended accounts, approximate last-five-minute presence, 24-hour generation stats, aggregated thumbs feedback.
- Users: name/email search, 25 rows per page, suspend/reactivate. Suspension revokes sessions and pending Google exchange codes and blocks new sessions. Accounts assigned the administrator role cannot be suspended through the dashboard. Existing public shared links and already running requests are not revoked by suspension; guest access remains available. Reactivation requires a fresh sign-in.
- AI usage: requests, outcomes, first token and total duration, current-prompt image/document counts, last opened model, terminal 429 failures, 7-day UTC request chart. Not provider token/cost/remaining quota accounting; excludes pre-validation failures and background title/memory model calls. Counts start after installing the patch. A 429 can reflect a quota or other provider throttling; it does not reveal remaining quota.
- Security & email: aggregate failed password logins, persistent rate limit rejections, Brevo verification/recovery API acceptances and failures. API acceptance is not inbox delivery. Excludes local pre-body rejections and OAuth login failures. See Brevo for delivery/bounce status.
- Announcements: plain text, maximum 500 characters; save empty text to clear. Visible active chat tabs refresh approximately every 90 seconds.
- Audit log: latest 100 admin actions. Account suspension/reactivation and announcement writes are audited transactionally.
- Configuration: read-only limits and service configuration presence; not live availability checks. Runtime changes to quotas, maintenance mode, administrator grants through the dashboard, provider quota/token billing and 2FA enforcement are not implemented in this patch.

Presence stores a hash of the existing browser/account identity (not IP or email) and last seen, retained for about 24h; metrics and operational counts retained for 90 days, cleanup runs hourly while backend is running. Audit events retained. Activity counts are approximate and can include separate guests/devices, not unique visitors. Metrics are best effort and cannot guarantee capture during crashes. Disclose these operational metrics in your privacy policy.

## Verify before deployment

From backend: `node --test test/admin.test.js test/account-upgrade.test.js test/brevo-email.test.js test/guest-quota.test.js test/core.test.js test/attachment-pipeline.test.js`.
From frontend: `npm run build`. No new npm packages.

1. Sign in with verified administrator. Confirm `/api/auth/me` returns user.role = admin and Admin button appears. An ordinary account must have user.role = user and no Admin button. An unverified or suspended admin account must not authorize admin. Demote a test administrator in Neon and confirm the next admin API request fails.
2. Verify `/api/admin/overview` rejects unauthenticated users and ordinary accounts (401/403 with a valid X-Client-Id). Never paste session tokens into chat or terminal screenshots.
3. Create a separate disposable test account. Suspend it, verify its existing session and new login no longer work, then reactivate and sign in anew. Confirm audit entries. Do not test suspension on real customers.
4. Send text, image and document messages, edit/regenerate; refresh the metrics. Open another browser as a guest to test activity. Verify privacy: no prompts or attachments appear in the admin portal.
5. Publish a harmless announcement, verify it in another browser, then clear it. Confirm audit log.
6. Test existing password recovery, Google login, sharing, and mobile/PWA. Test real DB migration, build, production CORS and deployment before considering this release verified.

The database-role follow-up uses the same mock-based backend test approach; run the full test suite and frontend build on your installation. No live Neon migration or browser test is performed by the installer.
