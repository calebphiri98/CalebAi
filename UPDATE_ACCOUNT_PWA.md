# Caleb AI — account, security and PWA patch

This patch targets the original `Caleb_AI_Updated_Source.zip` plus `Caleb_AI_December_Update.zip`, i.e. the version with working Google OAuth and 15 renewable guest messages. It contains changed/new files only. No dependency or credential files are replaced; no data is deleted by migration. Back up your Neon database (or create a test branch) before first startup. The application creates the new tables/column on its first database access.

## Apply and verify

Extract the outer ZIP to a temporary directory. Review `Apply-Update.ps1`, then run it with `-Project C:\Users\User\Downloads\caleb-ai`. It validates the source hashes and checks that overwritten files match the baseline (including CRLF-equivalent text), makes a local backup, copies the patch, and verifies every file. If a file differs, it aborts before changing the project; merge that local change manually. If a copy fails, restore from the printed backup. No database is contacted by the script.

From the project root:

```powershell
cd backend
node --test test/core.test.js test/guest-quota.test.js test/attachment-pipeline.test.js test/account-upgrade.test.js test/brevo-email.test.js
cd ../frontend
npm run build
cd ..
```

No npm dependencies were added. Run `npm ci` in the relevant directory only if dependencies are missing. Start both servers as before. For PWA local testing use `npm run build` followed by `npm run preview`; add its actual origin (usually `http://localhost:4173`) to `ALLOWED_ORIGINS` on the local backend. Use the Vite dev server for normal development. Production HTTPS is required for the installable app except localhost. Chrome/Edge offer browser install or app install controls; on iPhone use Safari Share → Add to Home Screen. Installability still depends on browser support. AI generation remains online-only.

## Email configuration

This follow-up patch replaces Resend with the Brevo transactional HTTP API. Create an account, verify an individual sender at https://app.brevo.com/senders/list and generate an API key at https://app.brevo.com/settings/keys/api. Use the verified email address as EMAIL_FROM (plain email address, not a display-name format). Brevo may substitute a compliant address for free email domains; account approval and delivery limitations still apply. Disable transactional click tracking for these security links if enabled. Remove RESEND_API_KEY from the local and Render environment. Never expose API keys in frontend or Git. This follow-up requires the account/security/PWA patch to have already been applied. No database schema changes or new dependencies are needed.

Append to the existing backend `.env` and set the corresponding values on Render:

```dotenv
BREVO_API_KEY=
EMAIL_FROM=
EMAIL_FROM_NAME=Caleb AI
REQUIRE_VERIFIED_EMAIL=false
TRUST_PROXY_HOPS=0
ALLOWED_ORIGINS=
MAX_ACTIVE_AI_REQUESTS=8
```

Keep the existing `FRONTEND_URL`, local `http://localhost:5173` and deployed `https://calebai.vercel.app` respectively. No change to the existing Google credentials is required. Set `ALLOWED_ORIGINS` to a comma-separated list of any additional frontend origins you explicitly allow; the configured `FRONTEND_URL` is automatically allowed. Do not allow arbitrary origins. For Render, confirm its trusted proxy chain; set `TRUST_PROXY_HOPS=1` only if the service is always exactly one trusted proxy hop away. Leaving it at zero may group users behind a shared proxy in one IP bucket. Never blindly trust forwarded headers. Set `FIRST_TOKEN_TIMEOUT_MS=20000` if you want faster fallback for ordinary text; keep all existing attachment timeout values.

The Forgot password button appears when mail is configured. Password reset links expire after 30 minutes and verification links after 24 hours. A new link invalidates the previous link of the same type. Password reset signs out all existing sessions; changing a password signs out other sessions. Existing Google-linked accounts are treated as verified; Google-only accounts manage their passwords through Google. Existing password accounts are not silently treated as verified. Verification enforcement is intentionally off to preserve working access while email is configured; enable `REQUIRE_VERIFIED_EMAIL=true` only after verifying public delivery and preparing existing users. When enabled, unverified password accounts can sign in and access settings but cannot send AI requests until verified. Verification does not apply to anonymous guests. Account email is read-only; display name can be edited. Recovery is sent asynchronously by the running server, not by a durable mail job queue. The generic recovery response does not guarantee delivery; check the provider dashboard if mail does not arrive.

## Chat, performance and security

Edit the latest user message via the pencil button and Save & resend. Existing attachments are retained. Retry/regenerate the last response using the refresh button (including a final unanswered user message). A successful replacement overwrites that turn; if the AI fails or the user stops, the previous saved text/reply stays intact. Older turns are deliberately not editable, and there is no version-history UI. Edits and retries count as AI requests for guests; existing share snapshots do not change.

The chat preflight now fetches conversation metadata rather than full history and thumbnails. Independent history/memory and attachment queries run in parallel. Attachment writes are grouped in transactions. The Markdown renderer is loaded separately from the initial app. Ordinary text skips repeated attempts on a failed model before fallback; heavy requests keep the previous longer timeouts. No real provider latency benchmark has been performed.

Database-backed rate limits: 30 authentication requests / 10 minutes per IP; 10 password login requests / 15 minutes per email; 3 reset/register requests / hour per email per operation; 4 sensitive account operations / hour per account per operation; 60 chat requests / 10 minutes per IP and 20 / 10 minutes per owner. These are initial conservative defaults, especially on shared networks. A per-process active request limit protects memory and blocks overlapping responses from the same owner; it is not distributed across multiple server replicas. Guest allowance remains 15 per 24 hours. CORS is restricted to configured origins; auth payloads are limited; security headers and no-store on API responses are added. Session tokens still use existing bearer storage in localStorage and require protection against XSS. This is an incremental hardening patch, not a security audit. The PWA service worker caches only public static assets, not API responses, personal chats or account credentials.

## Acceptance tests on a staging installation

- Run all backend tests including the Brevo mock tests (not live DB or email delivery). Run the Windows production build.
- Create a password account with mail configured. Confirm the verification email arrives; click it and confirm the account shows verified. Test expiry, replay and resending.
- Request a password reset for both an existing and a nonexistent address; confirm generic success. Use a real reset link, verify old password fails and existing sessions expire. Test Google login again.
- Change display name; change password; sign out other sessions; confirm another account cannot access profile or chats.
- Confirm rate limiting returns 429, guest quota is still 15, and chat sharing works.
- Edit latest user message with an attachment. Regenerate; simulate error/stop and confirm old reply remains on reload. Test from two tabs.
- Test install in Chrome/Android and Safari/iOS; check offline fallback and check Cache Storage does not contain chat data. Test mobile composer and real long attachment response.
- Compare cold/warm first response latency with prior version. Verify CORS from the real Vercel origin and Render proxy IP settings.

This patch was tested in the analysis environment with 15 passing automated tests and JSX parsing; a complete frontend build was blocked by the Windows-only native Rolldown dependencies in the uploaded archive on Linux. Live Neon migrations, email delivery, OAuth, PWA install, mobile layout and real Gemini performance require staging tests. Rotate previously exposed credentials before public deployment.
