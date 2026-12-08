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

1. Log into a synthetic workspace and upload SYNTH-INV-2001 through SYNTH-INV-2004 through the universal uploader. Confirm all dates, synthetic buyer addresses and opening payments. With zero previously paid, these fixture invoices should add the documented synthetic total outstanding.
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
  - Reprocessed a stored synthetic buyer reply on fixture invoice `SYNTH-INV-2003` with a synthetic provider adapter. The test covered the merchant single-link cap, tranche creation, owner approval and document attachment without retaining provider identifiers or links in this public report.
  - Verified live polling worker startup (`pollingWorkerRunning: true`, `pollingStatus: 'Active'`, 15s interval) and `/health/live` & `/health/ready` returning HTTP 200.
- **Synthetic provider verification:** Verified the end-to-end Test Mode payment fixture with synthetic provider identifiers, settlement state and zero outstanding balance. No live financial record is represented by this public evidence.
- **Hybrid AI Engine, Autopilot & Workspace UI verification:**
  - Diagnosed real Gemini failures (`HTTP 400 INVALID_ARGUMENT` on malformed display-name model strings / `HTTP 503` high demand on `gemini-3.8-flash` & `gemini-3.1-flash-lite`; `HTTP 404` retired `gemini-2.5-flash*`). Verified via live `models.list()` + multi-turn function calling that `gemini-3.5-flash-lite` (primary) and `gemini-3.6-flash` (fallback) are available and pass tool calling cleanly.
  - Added centralized AI provider wrapper (`backend/ai.js`), email quote normalizer (`backend/normalize.js`), English/Hindi template engine (`backend/templates.js`), centralized approval policy (`backend/policy.js`), non-destructive telemetry/queue/mode schema migrations (`backend/schema.sql`, `backend/scripts/init.js`), and redesigned tabbed Invoice + Inbox workspace (`frontend/src/Detail.jsx`, `Settings.jsx`, `Workspace.jsx`, `styles.css`).
  - Added automated test suites: `tests/ai.test.js` and `tests/autopilot.integration.js`, plus expanded `tests/browser.js` checks.
  - **Final post-edit verification:** Historical provider checks are retained as engineering evidence but private workspace identifiers, transaction IDs and account details have been redacted. Current isolated fixture results are recorded at the end of this report.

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
  - Synthetic QA verification confirmed fixture invoice `SYNTH-INV-2003` and a synthetic worker record remained intact. Private workspace identifiers and salary details are intentionally redacted.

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

- **Root cause diagnosed & fixed:** Replaced the old flat 5-link sidebar with a categorized collapsible sidebar (`WORKSPACE`, `RECEIVABLES`, `WORKFORCE`, `BUSINESS`, `SYSTEM`) and registered direct React Router routes for all 15 screens (`Workspace.jsx`, `main.jsx`); upgraded `Overview` from receivables-only into a unified summary with quick actions, inline Copilot execution, Workforce Autopilot status, unified Needs Attention, Business Impact metrics, and Recent Agent Activity; relocated `WhatsApp Connection` (`Settings → WhatsApp Connection`) out of `Workforce → Notifications` while keeping the single shared `LocalAuth` session. Private session identities are redacted. The audit also fixed the recorded SQL and attendance issues and added deterministic Copilot commands, reports and attendance warnings.
- **Database backup & migrations:** Saved a private pre-integration MySQL snapshot outside the public repository and ran `npm run db:init` against isolated QA schemas. Private production workspace identifiers, worker identities, attendance state and phone details are intentionally redacted here.
- **Final post-edit test & build results:**
  - `npm run build` compiled `frontend/dist` cleanly (`5.65s`, `0` errors).
  - `npm test` passed **31 of 31** unit tests (`0` failures).
  - `npm run test:integration` on `duespilot_test` passed **43 of 43** integration tests across all 8 suites (`0` failures), including `tests/operations.integration.js` covering Tasks, Smart Attendance GPS/token/challenge/replay guards/CSV escaping, Central AI Copilot Hinglish/deterministic/Gemini execution, Owner WhatsApp commands & worker spoofing isolation, Cash Flow live/test isolation, Reports PDF parsing & non-duplicate scheduled ticks, Business Impact counters, and Live Agent Activity.
  - `npm run test:browser` passed Playwright Chromium E2E across all 15 sidebar routes (`Overview`, `AI Copilot`, `Invoices`, `Inbox`, `Recovery`, `Workers`, `Tasks`, `Attendance`, `Payroll`, `Notifications`, `Automation`, `Cash Flow`, `Reports`, `Agent Activity`, `Settings`), direct URL reload + browser back/forward navigation, relocated `WhatsApp Connection` in Settings (removed from Workforce), mobile `390x844` zero horizontal overflow, and `0` console/page errors (`Browser PASS`).
  - `npm run test:mail` verified live Gmail `SMTP Connected` and `IMAP Connected`.
- **Blocked / manual live items:** Live mobile GPS capture against a phone requires a public HTTPS hostname configured in `ATTENDANCE_PUBLIC_ORIGIN` (unavailable on `localhost` HTTP). Live WhatsApp and external phone interaction require an owner-authorized test device and recipient. No phone number or linked account is published here.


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
  - The isolated QA fixture workspace remained intact with local backend and Vite health checks returning HTTP `200`. Private production invoice, worker and session details are redacted.


## WhatsApp incoming lock, @lid resolution, startup readiness & mobile attendance gateway (current check)

- **Root causes fixed:**
  - **MySQL 64-character named-lock overflow:** `backend/whatsappRecovery.js` constructed `duespilot:wa-in:${b}:${rawId.slice(0, 80)}`, which reached `79+` characters on long `@lid` provider IDs such as `false_134347365552361@lid_ACE03A729884B824F47AEBE43192C95D`. Added deterministic SHA-256 `base64url` lock hashing (`getWhatsAppLockName(workspaceId, messageId, scope)` -> 59 chars in `duespilot:wa-in:` and 60 chars in `duespilot:wa-ops:`), plus `boundedLockKey()` and explicit same-connection `SELECT GET_LOCK(?,0)` / `SELECT RELEASE_LOCK(?)` handling in `backend/db.js` (`exclusive()` destroys any connection whose lock release fails rather than returning it to a pool). Preserved raw `wa:<id>` / `provider_id` storage in MySQL.
  - **@lid sender resolution & diagnostics (`backend/workforce/whatsappWeb.js`, `Settings.jsx`):** Added `resolveIncomingSenderPhone()` using `whatsapp-web.js`'s `client.getContactLidAndPhone([from])` (`@c.us` PN lookup) and verified `@c.us` contact records, never casting `@lid` numeric prefixes into phone numbers; ignored unresolved `@lid` contacts safely while recording sanitized diagnostics; prevented duplicate listener attachment; added collapsible **Incoming listener & diagnostics** under `Settings → Integrations → WhatsApp Connection`.
  - **Vite / Backend startup race (`scripts/dev.js`):** Replaced parallel launch with bounded `/health/ready` HTTP readiness polling (`waitForBackendReady`) after `backend/scripts/init.js` and `backend/server.js`, aborting cleanly on duplicate backend or early exit and launching Vite only after Express returns `200 ready`.
  - **Attendance-only gateway & mobile UX (`backend/attendanceGateway.js`, `backend/operations.js`, `frontend/src/Operations.jsx`, `main.jsx`):** Added restricted `127.0.0.1:5080` gateway (`npm run attendance:gateway`) exposing strictly `/attendance`, `/mark.svg`, `/assets/*`, `/health/attendance`, `POST /api/attendance/context`, and `POST /api/attendance/location` (returning `404` on `/`, `/api/auth/me`, `/api/invoices`, `/api/workforce`, `/api/operations`); skipped `/api/auth/me` on `/attendance` in `main.jsx`; expanded deterministic attendance command matching (`Check in`, `Attendance`, `Main office aa gaya`, `Attendance laga do`, `Check out`) plus duplicate check-in / sequence guards (zero Gemini calls); upgraded mobile `AttendanceLink` UI with GPS permission error guidance for WhatsApp in-app browsers and copyable `CONFIRM <code>`.
- **Verified post-edit checks:**
  - `node --check` passed on `backend/db.js`, `whatsappRecovery.js`, `operations.js`, `workforce/whatsappWeb.js`, `attendanceGateway.js`, and `scripts/dev.js`.
  - `npm test`: **34 of 34** unit tests passed (`0` failures), including new `tests/locks-and-startup.test.js`.
  - `npm run build`: compiled cleanly (`1.33s`, generating `frontend/dist/assets/index-B307RfrL.js` and `index-CXRNLRzZ.css`).
  - `npm run test:integration` (`duespilot_ui_qa`): **43 of 43** integration tests passed across all 8 suites (`0` failures), verifying exact failing `@lid` ID concurrency/dedup, exception lock release, unresolved `@lid` isolation, reconnect listener survival, all 5 deterministic attendance phrases with 0 Gemini calls, duplicate check-in/out-of-sequence/expired/inaccurate/wrong-worker checks, and gateway route blocking.
  - `npm run test:browser` & `node tests/ui-redesign.js after` (`duespilot_ui_qa`): `Browser PASS` (`0` errors) across all 21 routes and 5 widths; Inbox redesign screenshots verified (`overflow: false`).
  - `npm run test:mail`: `SMTP Connected`, `IMAP Connected`.
  - **Runtime verification:** `npm run dev` started cleanly in order, the local application and attendance gateway health checks returned HTTP `200`, and owner routes remained blocked from the reduced gateway surface. Private session identities are redacted.
- **Pending manual owner steps (unverified without live phone/tunnel authorization):**
  - `cloudflared` is not installed (`winget install --id Cloudflare.cloudflared` needed if authorized), and no public Quick Tunnel or `ATTENDANCE_PUBLIC_ORIGIN` was exposed externally without owner authorization.
  - Live phone-to-phone incoming WhatsApp and live phone GPS tests require an owner-authorized test mobile number. No phone number is published here.


## Unified single-command development startup & runtime attendance lifecycle (latest check)

- **Architecture & features implemented:**
  - **Unified `npm run dev` manager (`scripts/dev.js`, `scripts/dev-attendance.js`, `package.json`):** Dependency-ordered startup, restricted gateway health verification, optional tunnel fallback, runtime attendance state sync and graceful shutdown. Temporary tunnel names and private operational identifiers are redacted.
  - **Attendance runtime lifecycle & stale-origin protection (`backend/attendanceRuntime.js`, `backend/operations.js`, `backend/workforce/schema.sql`, `backend/scripts/init.js`):** Added `origin VARCHAR(255) NULL` to `ops_attendance` with idempotent migration; added `verifyAttendanceReadyForLink()` before issuing WhatsApp `Check in`/`Check out` links; rejected (`410`) old Quick Tunnel tokens in `locate()` and `attendanceContext()` after URL rotation; exposed `attendanceRuntime` & `attendanceMobileReady` on `GET /api/operations` and added `POST /api/operations/attendance-runtime/check`.
  - **Settings & Operations UI (`frontend/src/Settings.jsx`, `frontend/src/Operations.jsx`):** Added Gateway status, Tunnel status, Current public HTTPS origin, Last successful health check, Mobile attendance readiness badge, `Check tunnel health` button, and disconnect warnings under `Settings → Attendance`.
  - **Docs (`README.md`, `backend/.env.example`):** Documented unified `npm run dev`, `npm run dev:local`, `CLOUDFLARED_PATH`, and production `ATTENDANCE_PUBLIC_ORIGIN`.
- **Verified post-edit checks (`duespilot_ui_qa` & syntax/build):**
  - `node --check scripts/dev.js`: passed.
  - `npm test`: **36 of 36** unit tests passed (`0` failures).
  - `npm run build`: compiled cleanly (`741ms`, `frontend/dist/assets/index-DQeVG25J.js 478.78 kB`).
  - `npm run test:integration` (`DB_NAME=duespilot_ui_qa`): **44 of 44** integration tests passed (`0` failures).
  - `npm run test:browser` (`DB_NAME=duespilot_ui_qa`): `Browser PASS`.
- **Live runtime checks (`duespilot`):**
  - **Run #1 (`npm run dev`):** Verified tunnel detection, the restricted attendance route, safe duplicate startup failure and gateway health. The temporary URL is redacted.
  - **Run #2 (`npm run dev` restart):** Verified non-fatal tunnel health fallback, local backend and frontend readiness, and clean shutdown. Temporary public tunnel names are intentionally redacted.
  - **Run #3 (`npm run dev:local`):** Verified `--local` mode (`[Gateway] Disabled (--local)`, `[Attendance] Unavailable`), Backend `5000` & Frontend `5173` ready, and graceful shutdown.
# December 2026 audit rerun

The final focused pass was checked on 9 December 2026 using Node.js 24.15.0. Unit tests passed 41/41, including invoice-migration and Copilot positive/negative regressions. The latest reported isolated serial MySQL/API result passed 50/50, giving 91/91 combined tests and backend coverage of 78.59% lines, 69.99% branches and 78.30% functions. A fresh `duespilot_final_qa` rerun in this environment was blocked because MySQL at `127.0.0.1:3306` timed out. The recorded browser regression passed with zero console/request failures. The recorded accessibility journey had zero confirmed axe violations; this pass corrected Workers/Payroll table captions and column scopes and matched the Integrations select accessible name to its visible label. The landing color-contrast review remains intentionally deferred to the planned landing redesign. The Vite production build, application-wide lint, focused lint and formatting check passed.

Dependency status changed from the previously observed `npm audit --omit=dev` result of 16 vulnerabilities (11 high, 5 moderate, 0 critical) to zero vulnerabilities in both full and production-only audits. WhatsApp remains on `1.34.8`; compatible overrides update `@puppeteer/browsers` to `3.3.1`, `chromium-bidi` to `161.0.8209-0` and `glob` to `15.0.3`. Compatibility smoke checks confirmed WhatsApp `Client`, Puppeteer launch, browser path helpers, CJS `archiver`, `glob.sync` and `archiver-utils` expansion. No installed `node_modules` files were edited, and the `whatsapp-web.js` downgrade suggested by `npm audit fix --force` was not applied.

The previously recorded benchmark measured helper median/p95 `0.0567/0.1237 ms` and loopback Express health median/p95 `1.1247/2.8399 ms`, with zero errors. No live Gmail, WhatsApp, Razorpay, public deployment or external submission was performed; owner-authorized provider acceptance remains the final manual verification requirement.

## Safe interactive Demo Mode

The focused demo implementation adds a separate hashed-cookie `demo_sessions` authorization path, per-session `businesses.demo=1` synthetic data, server-side action allowlisting, expiration/request limits, reset/exit cleanup, and provider-boundary rejection. The existing dashboard routes are reused. Horizon Digital seed data contains nine invoices, six workers, payroll, tasks, simulated conversations, attendance, cash inputs and activity records. Synthetic settlements are marked Demo/Test and excluded from live totals. `Run Demo Workflow` uses deterministic recovery processing plus a controlled `provider_mode='demo'` reconciliation event; it does not contact Gmail, WhatsApp Web/Chromium, Gemini, Meta or Razorpay.

Demo browser and MySQL integration verification is still pending until the isolated QA MySQL service is available. No public deployment or owner workspace access is part of Demo Mode.
