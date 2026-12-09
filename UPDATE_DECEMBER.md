# December update — Caleb AI

This is an overlay patch for the latest uploaded Caleb AI archive, not a standalone project. Extract it and copy the `caleb-ai` folder contents over the existing project. Keep `.env`, `backend/data`, `.git`, and all other existing files. No package dependencies changed. Back up your PostgreSQL database before starting the updated server; the schema adds `window_started_at` to `caleb_guest_usage` without deleting accounts or chats. Old guest usage expires on the first schema upgrade.

## Guest quota
15 accepted requests (including regeneration) in a 24-hour window starting on the first accepted request, refreshed by the database. The 16th prompts sign-in. Reloading does not reset the quota early. Browser identity can still be changed by clearing storage. Returning guests can continue in the same browser; existing claimed guest identities remain protected. The UI refreshes on focus, every minute, and before rejecting a send at zero. No account is required after the window expires.

## Attachment analysis
20 images and 2 documents of up to 20 MB each remain supported by the app. Large inline requests or requests with more than 10 images use file references; uploads are prepared in batches of 3, retaining image order and labels. Current attachments have priority over older attachments; a plain follow-up can retain the previous batch of 20 images. The app now gives at least 5 minutes for an attachment first response, 5 minutes per file preparation, 15 minutes SDK HTTP timeout, and a 20-minute overall attachment pipeline. Existing shorter environment values cannot override these minimums. These are application time allowances, not a promise that the provider or hosting supports them. A provider quota, file/context/page limit, proxy timeout, or exhausted memory can still cause failure. Office files are extracted as text (1.2 million characters per file); PDFs are sent as PDFs. No model retraining occurred. The assistant credits Caleb's application development and is truthful about the underlying model when asked about training.

## Tests to perform locally
- Run `node --test test/core.test.js test/guest-quota.test.js test/attachment-pipeline.test.js` in backend and `npm run build` in frontend.
- Register/sign in with credentials, toggle password visibility and test Google if configured. Use dark and light themes and 320/375/768px widths.
- In a guest browser, send 15 messages and verify the 16th opens sign-in. In a test database only, set the relevant guest row's window_started_at to more than 24 hours ago; refresh and verify 15 messages are available again. Send concurrent requests near the limit to check atomic enforcement.
- Test 11 and 20 images, request numbered descriptions of every image, then ask a follow-up. Test a large PDF and ask about its last pages. Test errors and Stop. Verify host body limits and timeouts.
- Verify a long draft scrolls internally and the typing text stays on one line while replies stream. Verify sharing still works.

## Verification in this package
Backend syntax checks and seven automated tests passed, including a mocked 20-image upload/order/cleanup test, ordinary-text path, quota query tests, passwords and document extraction limits. JSX syntax was parsed successfully. No live PostgreSQL, Gemini, OAuth, production Vite build or phone/browser tests were completed. The quota tests mock the database, so they do not prove real PostgreSQL concurrency.
