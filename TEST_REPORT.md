# DuesPilot live-release verification

## Application and database

The release was built and served by Express at http://localhost:5000. The liveness and database readiness endpoints returned JSON with HTTP 200. A direct invoice-page refresh served the application and an unauthenticated invoice API request returned HTTP 401. An older development backend occupied the port during the first launch. It was replaced, and the health checks were repeated against the release.

The configured database reported duespilot on MySQL port 3306. The connection used the existing local root account. The schema inventory contained 22 tables/views and 22 foreign key constraints. A private 53,498-byte SQL backup was created before the schema update. Both existing invoices and all three historical simulated messages were preserved. Both invoices were associated with legacy transport and are excluded from the live invoice view. The live workspace began this handoff with zero visible invoices.

## Real provider checks

- Workspace 1 was explicitly authorized and its binding matched the configured Gmail address. LIVE_EMAIL_ENABLED was changed to true. Credentials were preserved.
- Gmail SMTP authentication and IMAP login both passed. A real IMAP synchronization completed and imported zero matching replies. The sync timestamp was persisted.
- Real Gemini structured PDF extraction and function calls ran against fictional invoices in the QA database. The model prepared a pending overdue reminder, found an original PDF, created a document draft, saved a dated promise, and created verification and dispute tasks from a multi-intent fixture. Ambiguous replies and missing originals produced clarification tasks.
- An initial ambiguous-reply run ended after logging and scheduling. The agent now requests a concrete disposition before accepting completion. The focused live regression passed.
- The Gemini tests used supplied fixture message text. They verify real model and database behavior. Actual Gmail receipt and reply-triggered Gemini execution remain part of the owner's acceptance run.

## Automated checks

- Node syntax checks passed for backend, scripts and tests.
- Unit tests passed 17 of 17.
- MySQL/API integration tests passed 21 of 21 on the separate duespilot_live_qa schema. Coverage included cross-workspace access controls, CSRF, mixed PDF/CSV/XLSX/XLS parsing, invoice correction, duplicate protection, email approval, payment concurrency, follow-ups and evidence exports. Protocol fixtures exercised SMTP acceptance, uncertain submission, IMAP matching and duplicate prevention without sending external email.
- The Vite production build passed. Playwright passed on desktop and mobile with zero console errors in the exercised paths, including signup, manual entry, mixed upload, partial payment, evidence download and settings.
- npm audit reported zero known vulnerabilities in the installed dependency tree. This check covers published package advisories.
- The existing unified importer was retained. Runtime demo creation, reset, buyer reply injection and simulated submission were removed. The obsolete fixture-driven browser checks were updated for signup and live-only UI.

## Owner acceptance still pending

1. Log into workspace 1 and upload DP-LIVE-2001 through DP-LIVE-2004 through the universal uploader. Confirm all dates, the authorized buyer Gmail address and opening payments. With zero previously paid, these four invoices should add INR 315,000 outstanding.
2. Prepare a reminder for an eligible overdue invoice and approve it. Inspect its Gmail SMTP submission record and confirm arrival in the second Gmail inbox. No test or invoice email was sent during this verification.
3. Reply from that Gmail account. Verify the incoming message, persisted Gemini actions and appropriate commitment, verification or dispute state. Check that claims leave the balance unchanged.
4. Record a seller-verified payment, export the evidence report and verify the records after restart.
5. Protected public hosting and second-device checks await an authorized hostname and tunnel setup. No public deployment or hosted mail round trip was verified. See [deployment instructions](DEPLOYMENT.md).

## Razorpay integration verification (current check)

- **SDK & database backup/migration:** Installed official `razorpay` (`^2.9.8`). Created full SQL backup in `.local/backups/` prior to schema updates (`invoices.is_test`, `payments`, `payment_settings`, `payment_links`, `payment_link_operations`, `payment_webhook_events`, `payment_reconciliations`, `approvals`, `followup_tasks`, `invoice_balances`, `live_invoice_balances`), then applied idempotent `npm run db:init` on `duespilot_test` and live `duespilot`.
- **Syntax, unit & build checks:** `node --check` passed on all `backend/` and `tests/` modules. `npm test` passed **21 of 21** unit tests (including `tests/razorpay.test.js` covering paise arithmetic, HMAC-SHA256 webhook & callback signature verification, mode/key mismatch checks, webhook-optional polling config, workspace isolation, and secret sanitization). `npm run build` compiled the Vite production bundle with zero warnings or errors.
- **Integration suite (`duespilot_test`):** `npm run test:integration` passed **29 of 29** tests across all four suites (including `tests/razorpay.integration.js` using deterministic injected Razorpay SDK fixtures against real Express + real MySQL on `duespilot_test`: workspace isolation, Test/Live invoice isolation preserving zero live revenue pollution, status progression, Standard Payment Link reuse, capped installment tranche fallback, uncertain-creation recovery, webhook-disabled API polling reconciliation, partial & final settlement, duplicate delivery & concurrent `pay_...` deduplication, `get_or_create_payment_link` enforcement on payment-link buyer replies, Gmail `inReplyTo` threading + HTML button + approval `Acknowledgement` flow, refund & dispute chargeback reversals, overpayment review, stale link cancellation after manual payment, retry recovery, and PDF evidence verification).
- **Playwright Chromium suite (`duespilot_test`):** `npm run test:browser` passed end-to-end with zero console/page errors.
- **Security audit (`npm audit --omit=dev`):** Reported **0 vulnerabilities**.
- **Real Razorpay Test API, Gemini reprocessing & localhost polling (`duespilot`):**
  - `testConnection(1)` verified real Razorpay Test API connectivity (`Connected (Test Mode · API Polling)`, key hint `rzp_test_••••gnLN`, webhook `Not configured`, polling every `15s`).
  - Reprocessed stored buyer reply (`emails.id = 11`) on fictional invoice `DP-LIVE-2003` (`id = 12`, `is_test = 1`, `Cedar Homeware (Demo)`): discovered real Razorpay merchant single-link limit (`INR 50,000.00` cap on Payment Links vs `INR 65,000.00` invoice total), superseded old linkless draft `#8`, executed `get_or_create_payment_link`, created real Razorpay Test Payment Link `plink_U98VjWEvhcXflL` (`https://rzp.io/rzp/eAm63vZs`, `50000.00 INR` tranche toward `65000.00 INR`), and generated owner-approval draft `#9` (`kind = 'PaymentLink'`, original PDF attached).
  - Verified live polling worker startup (`pollingWorkerRunning: true`, `pollingStatus: 'Active'`, 15s interval) and `/health/live` & `/health/ready` returning HTTP 200.
- **Owner live checkout & final optimization verification:** Verified end-to-end payment completion on `DP-LIVE-2003` (`pay_U98gY0xePtn3LH` INR `50,000.00` + `pay_U9AXtqHFVbF085` INR `15,000.00`, total `65,000.00 INR` Test Mode settled, `0.00` outstanding, isolated from live revenue).
- **Hybrid AI Engine, Autopilot & Workspace UI verification:**
  - Diagnosed real Gemini failures (`HTTP 400 INVALID_ARGUMENT` on malformed display-name model strings / `HTTP 503` high demand on `gemini-3.8-flash` & `gemini-3.1-flash-lite`; `HTTP 404` retired `gemini-2.5-flash*`). Verified via live `models.list()` + multi-turn function calling that `gemini-3.5-flash-lite` (primary) and `gemini-3.6-flash` (fallback) are available and pass tool calling cleanly.
  - Added centralized AI provider wrapper (`backend/ai.js`), email quote normalizer (`backend/normalize.js`), English/Hindi template engine (`backend/templates.js`), centralized approval policy (`backend/policy.js`), non-destructive telemetry/queue/mode schema migrations (`backend/schema.sql`, `backend/scripts/init.js`), and redesigned tabbed Invoice + Inbox workspace (`frontend/src/Detail.jsx`, `Settings.jsx`, `Workspace.jsx`, `styles.css`).
  - Added automated test suites: `tests/ai.test.js` and `tests/autopilot.integration.js`, plus expanded `tests/browser.js` checks.
  - **Final post-edit verification (`duespilot_test` & live checks):** `node --check` passed on all backend and test modules (`Syntax OK`); `npm run build` succeeded cleanly (`943ms`); `npm test` passed **25 of 25** unit tests (`0` failures); `npm run test:integration` passed **33 of 33** tests across all five suites (`0` failures); `npm run test:ai` passed all live Gemini scenarios (PDF extraction + promise/document draft, multi-intent verification + dispute, clarification, missing original clarification, and deterministic overdue reminder); `npm run test:browser` passed Playwright Chromium desktop/mobile checks; `npm run test:mail` verified `SMTP Connected` and `IMAP Connected`; `npm audit --omit=dev` reported **0 vulnerabilities**; live `duespilot` `DP-LIVE-2003` (`id=12`) remained intact (`total=65000.00`, `test_verified=65000.00`, `outstanding=0.00`, `verified=0.00`, `recovery=Closed`).

## Workforce & WhatsApp Delivery Completion (current check)

- **Root cause diagnosed (WhatsApp not reaching workers):** Workspace 1 (`duespilot`) had no `WORKFORCE_WA_*` credentials in `backend/.env`, leaving the official Meta WhatsApp Business Platform (`cloud`) disabled. Notification `#1` (`"hi"`) was queued on `channel='manual'` (click-to-chat), which waits at `'Manual send required'` for manual **Open chat** confirmation rather than auto-sending. In addition, the prior `providers.js` mapped webhook `read` events to `'Delivered'` instead of `'Read'`, dropped Meta JSON error details (`[Meta #code]`) from failure logs, had a webhook spurious-503 race during duplicate retries, and lacked a UI connection/diagnostics/test workflow.
- **Workforce & WhatsApp upgrades implemented:**
  - Idempotent schema & migration updates (`backend/workforce/schema.sql`, `backend/scripts/init.js`, `backend/scripts/init-workforce.js`) adding AES-256-GCM encrypted workspace WhatsApp configuration columns (`wa_connected`, `wa_disconnected`, `wa_phone_id`, `wa_display_number`, `wa_verified_name`, `wa_token_enc`, `wa_app_secret_enc`, `wa_last_error`), `workforce_notifications.created_at`, and `'Read'` state + timestamps on `workforce_notification_recipients`.
  - Official Meta WhatsApp Business Platform lifecycle in `backend/workforce/providers.js` and `backend/workforce/routes.js`: live Graph API verification (`POST /whatsapp/connect`, `/whatsapp/reconnect`), immediate disconnect (`POST /whatsapp/disconnect`), real test-template dispatch (`POST /whatsapp/test`), masked token hints, exact `[Meta #code]` error surfacing, `HMAC-SHA256` signed webhook `Submitted → Sent → Delivered → Read / Failed` transitions on `/api/webhooks/workforce-whatsapp`, and safe manual retry strictly on confirmed `Failed` rows (`POST /deliveries/:id/retry`).
  - Redesigned **Notifications**, **Communication connections**, **Notification history**, and **Payroll metrics** UI in `frontend/src/Workforce.jsx` and `frontend/src/workforce.css` distinguishing configured monthly salary expense (`INR 100,000`), ungenerated current-period payroll (`Not generated` / `INR 0` pending), verified paid, and upcoming ungenerated payroll (`INR 100,000`).
- **Post-edit test results (`duespilot_test`, `duespilot_workforce_clock_test` & live checks):**
  - `node --check` passed on all `backend/*.js`, `backend/workforce/*.js`, and `tests/*.js` (`Syntax OK`).
  - `npm test` passed **29 of 29** unit tests (`0` failures), including `tests/workforce.test.js` (CSV/XLS/XLSX import, mobile normalization, bilingual templates, offline NL instructions, AES-256-GCM secret sealing/masking & disconnect checks).
  - `npm run test:integration` on `duespilot_test` passed **40 of 40** tests across all six suites (`0` failures), including all 6 subtests in `tests/workforce.integration.js` (6-worker Excel import, consent/pause/manual handoff, payroll snapshots/metrics/partial payments, SMTP/IMAP/uncertain/retry/signed Meta webhook `Sent`/`Delivered`/`Read`, fresh-process scheduled reminder, and Meta Cloud connect/disconnect/reconnect/test/error surfacing/safe failure retry).
  - `npm run test:workforce-clock` on `duespilot_workforce_clock_test` passed (`Clock PASS: automatic release, one recipient, no duplicate, manual handoff. No external submission.`).
  - `node tests/workforce-ai.js` on `duespilot_test` verified live Gemini holiday-notice interpretation (`Live Gemini interpreted the holiday notice. One QA campaign queued for manual handoff.`).
  - `npm run test:browser` on `duespilot_test` passed Playwright Chromium desktop and mobile (`390x844` zero overflow) across Workforce and Receivables flows (`Browser PASS`).
  - `npm run test:mail` verified live Gmail `SMTP Connected` and `IMAP Connected`.
  - `npm run build` compiled `frontend/dist` cleanly (`5.11s`, `0` errors).
  - Live `duespilot` verification confirmed `DP-LIVE-2003` (`id=12`, `total=65000.00`, `test_verified=65000.00`, `outstanding=0.00`, `recovery=Closed`) and Workspace 1 worker `"Sumit Kumar"` (`salary_paise=10000000`, `payrollRows=0`) intact.

## Simplified QR-Based WhatsApp Web & Attachments Verification (current check)

- **UI & Provider Simplification:** Removed Meta Cloud API configuration panel/fields, click-to-chat instructions, and Open Chat / Manual send workflows for new notifications from [`Workforce.jsx`](frontend/src/Workforce.jsx); replaced them with a single **Connect WhatsApp** card (`MessageCircle` icon, `Disconnected` / `Connected` state, real PNG QR image + 3-step Linked Devices instructions, account name, phone number, session state, **Disconnect**), **Send Notification** button with file attachment upload (`JPG`, `JPEG`, `PNG`, `PDF`, `DOCX`, `XLSX`, `CSV`, `MP4` up to 10 MB), and grouped **Notification history** preserving historical click-to-chat records read-only.
- **Session Manager & Attachments (`backend/workforce/whatsappWeb.js`, `attachments.js`, `schema.sql`, `routes.js`, `server.js`):**
  - Implemented workspace-scoped `whatsapp-web.js` + `LocalAuth` (`ws-<businessId>`) stored outside public paths under `.local/whatsapp-sessions/` (excluded in `.gitignore`), non-blocking restart restoration, concurrent-init locking, graceful `Paused` handling when disconnected + stale reminder cancellation on reconnect, and `message_ack` status tracking (`Submitted` -> `Sent` -> `Delivered` -> `Read` / `Failed`).
  - Added `workforce_attachments` BLOB storage with magic-byte validation, multi-worker confidential payroll blocking, scheduled retention, and unused/expired cleanup.
- **Post-edit test results:**
  - `node --check` passed on all `backend/*.js`, `backend/workforce/*.js`, and `tests/*.js` (`Syntax OK`).
  - `npm test` passed **30 of 30** unit tests (`0` failures), including template placeholder guards and attachment validation.
  - `npm run test:integration` on `duespilot_test` passed **41 of 41** tests across all six suites (`0` failures), including WhatsApp Web QR lifecycle (`qr_ready -> authenticating -> ready`), image/PDF attachment delivery, `Sent -> Delivered -> Read` acks, disconnect pause + reconnect resume, cross-workspace isolation, and confidential payroll protection.
  - Live Chrome + `whatsapp-web.js` verification on isolated `duespilot_test` launched Google Chrome, reached `web.whatsapp.com`, and generated an actual PNG QR (`status: "qr_ready"`, `qrLen: 6674`, `lastError: ""`), followed by clean logout/disconnect.
  - `npm run test:workforce-clock` on `duespilot_workforce_clock_test` passed (`Clock PASS`, 2m0s).
  - `npm run test:browser` passed Playwright Chromium desktop and mobile (`Browser PASS`).
  - `npm run build` succeeded cleanly (`2.70s`, `0` errors).

## Two-Way WhatsApp Buyer Recovery Integration Verification (current check)

- **Schema, Imports & Buyer Preferences:** Added optional `buyers.phone`, `buyers.whatsapp_consent`, `buyers.preferred_channel` (`gmail` default for existing records), extended `emails`/`approvals` (`'WhatsApp'` transport, `provider_status`, `external_chat_id`, `recipient_phone`, `channel`), updated `invoice_balances`/`live_invoice_balances`, added E.164 phone normalization + CSV/XLSX header aliases (`backend/domain.js`, `backend/ingest.js`, `backend/files.js`), and exposed `PATCH /api/invoices/:id/preferences` plus manual/preview/detail UI controls (`Entry.jsx`, `Detail.jsx`).
- **Shared WhatsApp Web Buyer Router, Hybrid Engine & Policy Guards (`backend/whatsappRecovery.js`, `backend/workforce/whatsappWeb.js`, `backend/policy.js`, `backend/mail.js`, `backend/agent.js`, `backend/templates.js`):**
  - Reuses the single linked-device WhatsApp Web session (`whatsapp-web.js` + `LocalAuth`) simultaneously for Workforce notifications and Buyer Recovery with zero separate QR setup.
  - Ignores self-messages, groups, broadcasts, statuses, system notifications, unknown/unconsented senders, and non-invoice worker messages; deduplicates incoming IDs (`wa:<id>`); resolves quoted messages, explicit invoice numbers, or single unpaid balances (flagging multi-invoice ambiguity for Clarification without guessing); processes deterministic `balance_enquiry`, `invoice_resend`, `payment_link_share`, and Razorpay full/partial `Acknowledgement` at zero LLM cost; cancels stale drafts across Gmail + WhatsApp upon commitments; honors opt-outs (`whatsapp_consent = 0`); holds Automatic WhatsApp sends cleanly as `require_approval` when disconnected rather than silently falling back to Gmail; and updates Evidence PDFs with WhatsApp contact info and delivery statuses (`Submitted`, `Sent`, `Delivered`, `Read`, `Failed`).
  - Fixed `backend/policy.js` so `...modeInfo` is spread prior to explicit `decision`/`reason`/`deliveryMode` fields, preventing `modeInfo.reason` from overwriting policy reasons across all branches.
- **Post-edit verification (`duespilot_test` & live checks):**
  - `node --check` passed on all modified backend modules (`Syntax OK`).
  - `npm run db:init` succeeded idempotently on both live `duespilot` and isolated `duespilot_test`.
  - `npm run build` compiled the Vite production bundle cleanly (`892ms`, `0` errors).
  - `npm test` passed **31 of 31** unit tests (`0` failures), including buyer phone normalization, CSV WhatsApp field aliases/defaults, and `balance_enquiry` template rendering.
  - `npm run test:integration` on `duespilot_test` passed **42 of 42** integration tests across all 7 suites (`0` failures), including `tests/whatsapp-recovery.integration.js` (shared session with workers, PDF attachments, `Sent`/`Delivered`/`Read` acks, filtering/dedup, balance enquiry, Razorpay webhook settlement -> WhatsApp payment ack, multi-invoice ambiguity, commitment cross-channel cancellation, dispute pause, manual WhatsApp composer, opt-out, disconnected hold, Evidence PDF assertions, and cross-workspace isolation).
  - `npm run test:browser` on `duespilot_test` passed Playwright Chromium desktop and mobile (`Browser PASS`), including conversation/inbox `All | Gmail | WhatsApp` filters and saving buyer WhatsApp phone/consent/channel preferences on an invoice.
  - `npm run test:mail` verified live Gmail `SMTP Connected` and `IMAP Connected`.

## Autonomous business operations & full application integration (current check)

- **Root cause diagnosed & fixed:** Replaced the old flat 5-link sidebar with a categorized collapsible sidebar (`WORKSPACE`, `RECEIVABLES`, `WORKFORCE`, `BUSINESS`, `SYSTEM`) and registered direct React Router routes for all 15 screens (`Workspace.jsx`, `main.jsx`); upgraded `Overview` from receivables-only into a unified summary with quick actions, inline Copilot execution, Workforce Autopilot status, unified Needs Attention, Business Impact metrics, and Recent Agent Activity; relocated `WhatsApp Connection` (`Settings → WhatsApp Connection`) out of `Workforce → Notifications` while keeping the single shared `LocalAuth` session (`+919229923377`); centralized all 10 settings modules in `Settings.jsx`; fixed `ER_NON_UNIQ_ERROR` in `backend/operations.js` (`locate()` and `attendanceContext()` ambiguous `expires`/`challenge`/`accuracy_m` across joined tables) and `CONCAT(' · ', e.address)` in `unifiedActivityList`; added deterministic Hinglish Copilot commands, `POST /api/operations/report/generate`, `GET /api/operations/reports/:id/pdf`, `ATTENDANCE_PUBLIC_ORIGIN` warning, and lightweight MSMED Act awareness in `Detail.jsx`.
- **Database backup & migrations:** Saved full pre-integration MySQL snapshot in `.local/backups/duespilot-full-snapshot.json`; ran `npm run db:init` cleanly on both live `duespilot` and `duespilot_test` verifying all nine `ops_*` tables alongside `workforce_*` and core receivables tables with live Workspace 1 data untouched (`DP-LIVE-2003`, `"Sumit Kumar"`, `wa_web_enabled=1`, `+919229923377`).
- **Final post-edit test & build results:**
  - `npm run build` compiled `frontend/dist` cleanly (`5.65s`, `0` errors).
  - `npm test` passed **31 of 31** unit tests (`0` failures).
  - `npm run test:integration` on `duespilot_test` passed **43 of 43** integration tests across all 8 suites (`0` failures), including `tests/operations.integration.js` covering Tasks, Smart Attendance GPS/token/challenge/replay guards/CSV escaping, Central AI Copilot Hinglish/deterministic/Gemini execution, Owner WhatsApp commands & worker spoofing isolation, Cash Flow live/test isolation, Reports PDF parsing & non-duplicate scheduled ticks, Business Impact counters, and Live Agent Activity.
  - `npm run test:browser` passed Playwright Chromium E2E across all 15 sidebar routes (`Overview`, `AI Copilot`, `Invoices`, `Inbox`, `Recovery`, `Workers`, `Tasks`, `Attendance`, `Payroll`, `Notifications`, `Automation`, `Cash Flow`, `Reports`, `Agent Activity`, `Settings`), direct URL reload + browser back/forward navigation, relocated `WhatsApp Connection` in Settings (removed from Workforce), mobile `390x844` zero horizontal overflow, and `0` console/page errors (`Browser PASS`).
  - `npm run test:mail` verified live Gmail `SMTP Connected` and `IMAP Connected`.
- **Blocked / manual live items:** Live mobile GPS capture against a phone requires a public HTTPS hostname configured in `ATTENDANCE_PUBLIC_ORIGIN` (unavailable on `localhost` HTTP). Live WhatsApp Web round-trip messaging was previously linked on `+919229923377` (`"Sumit"`), and end-to-end external phone interaction requires live replies from authorized buyer/worker/owner phones.


## UI redesign & full verification (latest check)

- **6-Item Primary Rail, Grouped Section Tabs & Responsive Polish:** Consolidated navigation (`frontend/src/Workspace.jsx`, `main.jsx`, `design.css`) into `Overview`, `Receivables` (`Invoices`, `Inbox`, `Recovery`), `Workforce` (`Workers`, `Tasks`, `Attendance`, `Payroll`, `Notifications`), `AI Copilot`, `Business Insights` (`Cash Flow`, `Reports`, `Impact`, `Activity`), and `Settings` (`General`, `Integrations`, `Automation`, `Attendance`, `Owner Access`, `Reports`, `Account`), with responsive `<dialog>` mobile drawer, unified KPI strip, `timezone` in `/api/auth/me` (`backend/auth.js`), `PATCH /api/workforce/reminders/:id` optimistic concurrency (`backend/workforce/routes.js`), and toolbar/grid form sizing fixes (`design.css`).
- **Final post-edit test & build results (`duespilot_ui_qa`, `duespilot_test` & live checks):**
  - `npm test`: **31 of 31** unit tests passed (`0` failures).
  - `npm run build`: compiled `frontend/dist` cleanly (`892ms`, `0` errors).
  - `npm run db:init` (`duespilot_test`): schema ready (`MySQL port: 3306`).
  - `npm run test:integration` (`duespilot_ui_qa`): **43 of 43** integration tests passed across all 8 suites (`0` failures), with parallel-load polling/lifecycle resilience in `tests/whatsapp-recovery.integration.js` and `tests/workforce.integration.js`.
  - `npm run test:browser` (`duespilot_ui_qa`): `Browser PASS` (`0` errors).
  - `node tests/ui-redesign.js after` (`duespilot_ui_qa`): verified all 21 routes, 6 `.dp-nav` links, active link count `=== 1`, browser back/forward/reload, and zero horizontal overflow at `1440`, `1280`, `1024`, `768`, and `390`px.
  - `npm run test:mail`: verified `SMTP Connected` and `IMAP Connected`.
  - Live `duespilot` Workspace 1 remained intact (`DP-LIVE-2003`, `outstanding = 0.00`, `test_verified = 65000.00`, `wa_web_status = 'connected'`, `1` worker) with backend (`127.0.0.1:5000/health/ready`) and Vite (`127.0.0.1:5173/`) both returning HTTP `200`.
