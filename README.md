# DuesPilot AI

DuesPilot AI is a local receivables workspace for small businesses. Import an invoice, confirm its opening balance, review a Gemini-prepared email, track the buyer's response and record money the seller has verified receiving. Each invoice keeps its ledger, correspondence, commitments, reviews and evidence together.

## Prerequisites

- **Node.js** 22.13+ (Node.js 24 LTS recommended)
- **MySQL Server** 8.0 or newer running as a system service
- **MySQL Workbench** (optional graphical client for inspecting and administering the same database)

## Database Setup (MySQL Server + MySQL Workbench)

DuesPilot AI connects directly to your configured MySQL Server using `backend/.env`. It does **not** start or manage a separate bundled MySQL instance.

1. Start your local **MySQL Server** service (for example `MySQL80` on Windows, port `3306`).
2. Copy `backend/.env.example` to `backend/.env` only if `backend/.env` does not already exist. Keep your existing `backend/.env` credentials intact.
3. Configure the database variables in `backend/.env`:
   - `DB_HOST` (e.g. `127.0.0.1`)
   - `DB_PORT` (e.g. `3306`)
   - `DB_USER` (your MySQL username, e.g. `root` or a dedicated account)
   - `DB_PASSWORD` (your MySQL password)
   - `DB_NAME` (your target schema name, e.g. `duespilot`)
   - `SESSION_SECRET` (random secret of at least 32 characters)
   - Optional: `DB_SSL=true` or `DB_SERVER_PUBLIC_KEY_FILE` for `caching_sha2_password` on remote hosts.
4. Connect **MySQL Workbench** to the same `DB_HOST`, `DB_PORT`, `DB_USER`, and `DB_NAME` so both DuesPilot AI and MySQL Workbench operate on the exact same database.

### Creating a Dedicated User (Optional)

If you prefer a dedicated least-privilege MySQL user instead of `root`, execute the following in **MySQL Workbench** (replacing the password privately):

```sql
CREATE DATABASE IF NOT EXISTS duespilot CHARACTER SET utf8mb4;
CREATE USER 'duespilot_user'@'127.0.0.1' IDENTIFIED BY '<strong-password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES,
      CREATE VIEW, SHOW VIEW ON duespilot.* TO 'duespilot_user'@'127.0.0.1';
```

### Database Initialization & Schema Migration

Schema initialization is idempotent (`CREATE TABLE IF NOT EXISTS` and `CREATE OR REPLACE VIEW`). Repeated runs preserve all existing data without resetting or duplicating records.

```sh
npm ci
npm run db:init
```

If the configured `DB_NAME` does not exist yet:
- `npm run db:init` creates it automatically when the configured MySQL user has `CREATE DATABASE` privileges.
- If the user lacks `CREATE DATABASE` permission, `npm run db:init` outputs the exact `CREATE DATABASE` SQL statement to run in MySQL Workbench.

If migrating records from an older local `.local/mysql` backup snapshot (`.local/backups/duespilot-local-33317.json`), run:

```sh
npm run db:migrate-local
```

## Development Startup

Start the full unified development environment (MySQL schema init, restricted attendance gateway on `127.0.0.1:5080`, Cloudflare Quick Tunnel with HTTPS origin verification, Express API on `127.0.0.1:5000`, and Vite on `127.0.0.1:5173`):

```sh
npm run dev
```

`npm run dev` opens **only** the restricted attendance gateway publicly over HTTPS via `cloudflared` (never exposing owner APIs, MySQL, payroll, or WhatsApp session files) and automatically injects the verified `ATTENDANCE_PUBLIC_ORIGIN` into the backend without modifying `backend/.env`. If `cloudflared` is unavailable or fails, `npm run dev` logs a warning and starts the main local application safely with mobile attendance links disabled.

To start the application locally **without** opening a public Cloudflare Tunnel, run:

```sh
npm run dev:local
```

Open [DuesPilot on localhost](http://localhost:5173). Sign in to your existing business account or use **Get Started Free** to create an empty workspace.

### Database Troubleshooting

- **`Cannot reach MySQL Server at ... (ECONNREFUSED / ETIMEDOUT)`**: Ensure your MySQL Server service (`MySQL80` on Windows) is running and that `DB_HOST` and `DB_PORT` in `backend/.env` match the port MySQL is listening on.
- **`MySQL authentication failed for user ...`**: Verify `DB_USER` and `DB_PASSWORD` in `backend/.env` match the credentials you use in MySQL Workbench. Check whether the user is granted access from `localhost` / `127.0.0.1`.
- **`Database '...' does not exist`**: Run `npm run db:init` or run `CREATE DATABASE <DB_NAME> CHARACTER SET utf8mb4;` in MySQL Workbench.
- **`PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`**: For remote MySQL 8 servers using `caching_sha2_password`, set `DB_SSL=true` or provide `DB_SERVER_PUBLIC_KEY_FILE` in `backend/.env`.

## Configuration

Edit `backend/.env` locally and restart the API to apply changes:

- **Database and sessions.** `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL`, `DB_SERVER_PUBLIC_KEY_FILE`, and `SESSION_SECRET` configure the connection and server-side MySQL session store. `FRONTEND_URL` is the permitted origin. `COOKIE_SECURE=true` is for an HTTPS deployment behind a trusted reverse proxy.
- **Gemini AI engine.** Set `GEMINI_API_KEY`, a valid API model ID in `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), and optional `GEMINI_FALLBACK_MODEL` (default `gemini-3.6-flash`). Avoid human display names like `"Gemini 3.8 Flash"` or `"Gemini 3.5 Flash Lite"`. Supports document extraction, structured JSON output, and function calling via `@google/genai`, paired with a zero-token deterministic template engine (`backend/templates.js`) and `ai_requests`/`ai_jobs`/`ai_cache` operational telemetry.
- **Gmail.** `EMAIL_USER` and `EMAIL_APP_PASSWORD` belong to a dedicated Gmail test mailbox. The connector pins Gmail SMTP to TLS port 465 and IMAP to TLS port 993. `LIVE_EMAIL_ENABLED` defaults to `false`. `ALLOWED_BUYER_EMAILS` is a comma-separated list of approved test recipients.
- **Recovery policy & Autopilot.** Calendar logic uses `Asia/Kolkata`. Defaults are a three-day interval and three reminder attempts (`DEFAULT_FOLLOWUP_DAYS`, `MAX_FOLLOWUP_ATTEMPTS`). Workspaces default to `recovery_mode=manual` and can enable `automatic` mode (with optional per-invoice `inherit`/`manual`/`automatic` overrides and global Pause Autopilot). Centralized communication policy (`backend/policy.js`) automatically sends eligible routine emails via Gmail SMTP while holding disputes, payment reviews, sensitive terms, and ambiguous replies for owner approval.
- **Razorpay payments.** Bind Razorpay online collection to one authorized workspace (`RAZORPAY_WORKSPACE_ID=1`) via `RAZORPAY_ENABLED`, `RAZORPAY_MODE` (`test` or `live`), `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_ENABLED`, `RAZORPAY_WEBHOOK_SECRET`, optional `RAZORPAY_EXPECTED_ACCOUNT_ID`, `RAZORPAY_POLLING_ENABLED`, `RAZORPAY_RECONCILIATION_INTERVAL_SECONDS` (default `15`s in Test Mode), `RAZORPAY_LINK_EXPIRY_DAYS`, `RAZORPAY_ALLOW_PARTIAL_PAYMENTS`, and `PUBLIC_BASE_URL`. Test Mode payments tag `is_test = 1` / `provider_mode = 'test'` and remain isolated from live business revenue. See [Razorpay setup guide](RAZORPAY_SETUP.md).
- **PDF fonts.** Reports use available system fonts for Hindi. On Linux install Noto Sans Devanagari or set `PDF_FONT_PATH` and `PDF_BOLD_FONT_PATH` to local font files.

## Connect and exercise a dedicated live mailbox

1. Sign up for a regular business workspace. In **Account → Settings**, note its workspace ID. Verify the intended owner locally.
2. Enable two-step verification on the dedicated Gmail account and create a Google App Password. Configure `EMAIL_USER` and `EMAIL_APP_PASSWORD` in `backend/.env`.
3. Add only authorized test recipient addresses to `ALLOWED_BUYER_EMAILS`. Set `LIVE_EMAIL_ENABLED=true`. Bind the mailbox to the verified numeric workspace ID:

```sh
npm run db:bind-mailbox -- <workspace-id>
```

4. Restart the backend. In Settings, confirm **Gmail** and choose **Test SMTP and IMAP**. `npm run test:mail` performs a connection-only diagnostic without opening the inbox.
5. Add an overdue synthetic invoice addressed to an allowlisted test recipient. Run analysis, inspect the recipient, attachment, amount and message, then choose **Approve & send**.
6. Reply from that buyer mailbox in the same thread. Use **Sync inbox** or wait for the scheduled check.

The administrator binds a single Gmail mailbox to one workspace. Other businesses see **Email not connected**. If ALLOWED_BUYER_EMAILS is populated, it restricts delivery further. When empty, the bound owner authorizes the exact saved invoice buyer by reviewing and approving that draft. Settings also supports an explicitly confirmed diagnostic email to the connected mailbox, a confirmed buyer or an allowlisted address.

## Invoice and recovery rules

- **Input (Upload Invoices).** Click **+ Add Invoice** to upload one or multiple invoices together in any mix of **PDF (`.pdf`)**, **CSV (`.csv`)**, **Excel (`.xlsx`)**, and **Legacy Excel (`.xls`)** (up to 10 files, 10 MB per file, 50 MB total, 500 records per batch), or choose **Enter invoice manually**. Headers are normalized and mapped automatically (supporting internal names, human-readable headers, and optional buyer phone/WhatsApp consent/channel columns `buyer_phone`, `whatsapp`, `mobile`, `whatsapp_consent`, `communication_channel` while defaulting unspecified buyers to `gmail`). Multi-worksheet workbooks ignore non-invoice tabs (`Instructions`, `Summary`, `Expected Results`, `Test Cases`). Each business has unique invoice numbers; empty/missing numbers are never treated as false duplicates. Original PDFs and supporting files are stored privately in MySQL. The sample [PDF invoice](frontend/public/samples/sample-invoice.pdf) and [CSV template](frontend/public/samples/invoices.csv) are fictional.
- **Extraction.** Text PDFs use `pdf-parse`. Scans can use Gemini's native PDF input. The owner reviews all fields and confirms the opening payment amount (`0` is preserved when explicitly provided; blank opening paid amounts require owner confirmation). Without an API key, a basic labeled extractor recognizes printed labels and leaves unknown values blank.
- **Money.** INR amounts use MySQL `DECIMAL(14,2)` columns and exact integer paise (`BigInt`). Outstanding equals invoice total minus opening verified paid minus subsequent verified payments (manual and Razorpay) plus verified refunds/chargeback reversals. Original payment records are preserved on refunds/disputes alongside `payment_reconciliations` adjustments, transactional invoice locks, and unique provider payment keys (`provider_account_id`, `provider_mode`, `provider_payment_id`).
- **Razorpay collection & webhooks.** DuesPilot creates Standard Payment Links with `notify: { sms: false, email: false }` and `reminder_enable: false`, verifies raw HTTP `X-Razorpay-Signature` webhooks (`POST /api/webhooks/razorpay`) and signed buyer redirects (`GET /api/payment-status`), confirms payment/refund status directly against Razorpay REST APIs, and synchronizes active links via a background worker.
- **Prioritization.** Eligible invoices are ranked by overdue days, an amount contribution capped at 40 points, a missed-promise boost of 40, and a five-point deduction for prior reminders.
- **Agent, Two-Way WhatsApp & Hybrid Engine.** Straightforward reminders, explicit invoice PDF resends, unambiguous payment link shares, verified balance enquiries (`balance_enquiry`), and verified Razorpay partial/full payment acknowledgements execute deterministically via dynamic templates (`backend/templates.js`) at zero Gemini token cost. Complex, negated, disputed, commitment, or ambiguous replies invoke Gemini (`gemini-3.5-flash-lite`) with normalized thread quotes (`backend/normalize.js`), compact context, result caching, and classified retry/circuit-breaker protection (`backend/ai.js`). Buyer communication uses Gmail SMTP/IMAP and reuses the single linked-device WhatsApp Web session (`backend/workforce/whatsappWeb.js` + `backend/whatsappRecovery.js`) with strict worker/buyer separation, consent and opt-out enforcement, multi-invoice ambiguity clarification, `message_ack` status tracking, unified Conversation/Inbox channel filters, and cross-channel draft cancellation governed by `backend/policy.js` and ledger locks.
- **Replies & Inbox.** Document requests can produce a draft with the original PDF. Claims and disputes create reviews. Explicit promises create dated commitments and verification tasks. Synchronization tracks UID validity, processed UID, and message IDs.
- **Evidence.** An evidence PDF includes the verified ledger (broken down by Razorpay vs manual recovery and refunds), Razorpay links, reconciliation events, documents, communication history, buyer commitments, open reviews, and agent summaries.

## Verification

Ensure `DB_NAME` points to an isolated test database before running destructive or integration suites, and keep `LIVE_EMAIL_ENABLED=false` during testing:

```sh
npm run db:init
npm test
$env:DB_NAME='duespilot_live_qa'
npm run db:init
npm run test:integration
npm run build
npm run test:browser
```

Optional live provider checks:

```sh
npm run test:ai
npm run test:mail
```

## Project layout and operation

- `frontend/src/` contains the public site, buyer payment callback page (`PaymentStatus.jsx`), attendance location page (`Operations.jsx`), unified `Upload invoices` / manual entry modal (`Entry.jsx`), 6-section workspace rail + grouped tabs and responsive design styles (`overview`, `receivables/*`, `workforce/*`, `copilot`, `cash-flow`, `reports`, `impact`, `activity`, `settings/*`) in `Workspace.jsx`/`main.jsx`/`design.css`, conversation workspace (`Detail.jsx`), Workforce management (`Workforce.jsx`), Business Operations (`Operations.jsx`), and Centralized tabbed Settings (`Settings.jsx`, including WhatsApp Web QR connection under `Integrations`).
- `backend/operations.js` implements Task assignment/progress/review, Smart Attendance, Central AI Copilot, Owner WhatsApp commands, Cash Flow forecasting, Business Impact & Daily PDF Reports, and Live Agent Activity.
- `backend/schema.sql` and `backend/workforce/schema.sql` define the core receivables, Razorpay, Workforce, and Operations MySQL tables (`ops_*`, `workforce_*`). Both `npm run db:init` and `npm run db:workforce` apply migrations idempotently.
- `backend/razorpay.js` implements Standard Payment Link lifecycle, HMAC-SHA256 webhook and callback signature verification, API cross-checking, partial payment/refund/dispute reconciliation, and background recovery sync.
- `backend/ingest.js`, `backend/db.js`, `backend/ledger.js` and `backend/domain.js` implement universal file format detection, header/value normalization, Excel/CSV/PDF extraction, database access, financial and eligibility rules. `agent.js`, `mail.js`, `whatsappRecovery.js` and `jobs.js` implement the hybrid recovery loop, Gmail/WhatsApp transport and scheduling.
- `backend/scripts/` contains database initialization, local backup migration, sample generation (`npm run db:seed`) and mailbox binding (`npm run db:bind-mailbox`).
- `tests/` contains unit (`domain.test.js`, `ingest.test.js`, `razorpay.test.js`, `ai.test.js`, `workforce.test.js`), MySQL/API integration (`integration.js`, `transport.integration.js`, `upload.integration.js`, `razorpay.integration.js`, `autopilot.integration.js`, `workforce.integration.js`, `whatsapp-recovery.integration.js`, `operations.integration.js`), Playwright browser (`browser.js`) and opt-in live Gemini (`live-ai.js`) tests.

For a single-process local preview, run `npm run build`, set `FRONTEND_URL=http://localhost:5000`, then `npm start`. Express serves the compiled frontend and API together. `/health` checks database availability.

## Workforce

Open **Workforce** in the workspace navigation. Under **Workers**, download the Excel template, fill it with authorized contacts, upload it, review the rows and select **Import all**. CSV, XLS and XLSX files up to 3 MB and 1,000 workers per import are supported. Full name is required. An empty worker ID is generated automatically. Keep phone numbers as text and mark notification consent explicitly. Deactivation preserves the worker’s payment and communication history.

**Notifications** displays shared WhatsApp Web connection status and links centrally to **Settings → WhatsApp Connection** (where the owner connects, views the QR code, reconnects, or disconnects the single linked-device `whatsapp-web.js` + `LocalAuth` session under `.local/whatsapp-sessions/`). In **Notifications**, click **Send Notification** to choose one worker, multiple selected workers, all active consenting workers, or a department, write or template a personalized message (`{name}`, `{department}`, `{company}`), optionally attach an image, video, or document (`JPG`, `JPEG`, `PNG`, `PDF`, `DOCX`, `XLSX`, `CSV`, `MP4` up to 10 MB), and send immediately or schedule for later. Note that `whatsapp-web.js` uses unofficial WhatsApp Web linked-device automation (not Meta Cloud API) and depends on linked-device session lifetimes. Notifications track real status events (`Scheduled`, `Queued`, `Processing`, `Submitted`, `Sent`, `Delivered`, `Read`, `Failed`, `Paused`, `Cancelled`, `Delivery uncertain`).

**Payments** clearly distinguishes configured monthly salary expense, generated current-period payroll (`Not generated` until created), verified salary receipts, outstanding generated balance, and upcoming ungenerated payroll. Generating payroll creates fixed monthly salary records for active workers with a positive monthly salary who have joined. Check the outgoing bank or payment receipt before entering the amount, date and unique reference. The workspace owner attests to that evidence. Partial payments reduce the unpaid balance in integer paise. The form can send a confirmation to that worker. Bank transfers take place outside DuesPilot.

**Automation** has its own Autopilot switch, emergency pause, rule switches, default channel and workspace timezone. The initial timezone comes from `APP_TIMEZONE`. Autopilot generates current-month payroll and releases scheduled reminders while enabled. Turning it off leaves explicitly initiated communications available. Emergency pause stops new submissions across both paths. A provider can still complete a submission already in flight. For recurring reminders, the scheduler releases one overdue occurrence and advances to the next future local time. Keep the backend running for automatic execution.

The assistant accepts commands such as “Send a meeting reminder to all workers”, “Notify Rahul about tomorrow’s meeting”, “Schedule a meeting reminder to the Sales department for Monday at 10 AM” and “Show this month’s pending salaries”. Standard operations work offline from Gemini. Less structured message requests use the existing Gemini engine, with a separate workforce allowance of 12 logged requests per workspace per 24 hours.

For an existing installation, `npm run db:workforce` applies only the Workforce table definitions. The normal `npm run db:init` also includes them. Restart the backend after updating the code. Run the dedicated real-clock test with `DB_NAME=duespilot_workforce_clock_test` after initializing that separate schema. See the test report for verified results and live acceptance items.

## Business operations, tasks and attendance

From the project root, keep the existing backend configuration and run `npm run db:workforce` to install the additive operations tables. Start the existing application with `npm run dev`. The local frontend defaults to http://localhost:5173. For a production install, run `npm run build` and `npm start` with the existing database settings. Keep a single scheduler-enabled backend running and preserve its WhatsApp session storage.

- **Workforce → Tasks** assigns individual tasks to one or more consenting workers. Workers can reply with “TASK-123 start”, “TASK-123 50%”, “TASK-123 blocked” or a submission document. The owner can approve a submission or request corrections. Deadline reminders use Workforce Autopilot.
- **Workforce → Attendance** configures the office, allowed accuracy and radius, expected hours, retention and exception records. For phone GPS verification without exposing the dashboard, owner APIs, MySQL, payroll, or WhatsApp sessions, DuesPilot runs a restricted attendance-only gateway (`backend/attendanceGateway.js`, bound to `127.0.0.1:5080`) behind HTTPS.
  - **Local development (automated):** Install `cloudflared` (`winget install --id Cloudflare.cloudflared` on Windows or `brew install cloudflared` on macOS) and run **`npm run dev`**. This detects `cloudflared` (including Windows Registry PATH / `CLOUDFLARED_PATH`), rejects duplicate processes on ports `5000`/`5173`/`5080`, starts `backend/attendanceGateway.js`, starts a Cloudflare Quick Tunnel, verifies `${tunnelUrl}/health/attendance` over HTTPS, injects the live `ATTENDANCE_PUBLIC_ORIGIN` into the backend process without editing `backend/.env`, starts Vite (`5173`), monitors tunnel health continuously, automatically updates the backend origin over IPC if the tunnel reconnects, and shuts down all spawned processes cleanly on `Ctrl+C`. If `cloudflared` fails, the main application still starts with mobile links disabled. **Settings → Attendance** displays live Gateway status, Tunnel status, Public HTTPS origin, Last successful health check, and Mobile attendance readiness.
  - **Production deployments:** Configure a stable HTTPS reverse proxy routing `/attendance`, `/assets/*`, `/mark.svg`, `/health/attendance`, `POST /api/attendance/context`, and `POST /api/attendance/location` to `npm run attendance:gateway` (`127.0.0.1:5080`), set `ATTENDANCE_PUBLIC_ORIGIN=https://your-domain.example` in `backend/.env`, and start `npm start` without needing Cloudflare Quick Tunnel.
  - **Verification:** WhatsApp attendance triggers (`Check in`, `Attendance`, `Main office aa gaya`, `Attendance laga do`, `Check out`) verify public tunnel readiness before issuing time-limited tokens bound to the current origin (`ops_attendance.origin`) so expired tunnel links are rejected cleanly (`410`). Only `/attendance`, its static bundle/icon, `/health/attendance`, `POST /api/attendance/context`, and `POST /api/attendance/location` are exposed on the gateway.
- **Startup & Local Gateway Commands:** Run `npm run dev` for the full unified development startup (with restricted public attendance tunnel), `npm run dev:local` for local-only startup without a public tunnel, or `npm run attendance:gateway` for standalone gateway debugging on `127.0.0.1:5080`.
- **Business → Copilot** accepts business queries and authorized instructions. To enable owner commands, enter the owner’s international number, then send the displayed verification challenge from that number to the workspace WhatsApp account. Prefix future commands with `COPILOT`. The sending number must be distinct from the connected WhatsApp account. Revocation is available on the same screen.
- **Business → Cash flow** records owner-supplied cash snapshots and planned expenses. Projections use integer paise and distinguish generated payroll, estimated payroll and expected commitments. The potential scenario assumes collection of currently due live balances. An unknown cash snapshot leaves projected balances unknown.
- **Business → Reports** offers a PDF download, impact counts and delivery to the configured owner mailbox or verified WhatsApp number. Configure the hour in workspace local time and enable Workforce Autopilot for scheduled reports. **Activity** displays recent stored operations alongside workforce and receivables events. Queued reports and actual delivery statuses appear in the existing notification history.

The existing QR integration is unofficial. Delivery depends on the session, authorized contacts and provider availability. Keep credentials and QR/session files private. See IMPLEMENTATION_PROGRESS.md for implementation status and manual acceptance items.
