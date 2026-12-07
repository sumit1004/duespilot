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

Start both the Express API (`127.0.0.1:5000`) and the Vite React frontend (`127.0.0.1:5173`):

```sh
npm run dev
```

`npm run dev` connects to your configured MySQL Server, ensures the schema is ready, starts the backend API + scheduler, and launches Vite.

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

- **Input (Upload Invoices).** Click **+ Add Invoice** to upload one or multiple invoices together in any mix of **PDF (`.pdf`)**, **CSV (`.csv`)**, **Excel (`.xlsx`)**, and **Legacy Excel (`.xls`)** (up to 10 files, 10 MB per file, 50 MB total, 500 records per batch), or choose **Enter invoice manually**. Headers are normalized and mapped automatically (supporting both internal names like `number,buyer,email,issued,due,total,opening_paid` and human-readable headers like `invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount`). Multi-worksheet workbooks ignore non-invoice tabs (`Instructions`, `Summary`, `Expected Results`, `Test Cases`). Each business has unique invoice numbers; empty/missing numbers are never treated as false duplicates. Original PDFs and supporting files are stored privately in MySQL. The sample [PDF invoice](frontend/public/samples/sample-invoice.pdf) and [CSV template](frontend/public/samples/invoices.csv) are fictional.
- **Extraction.** Text PDFs use `pdf-parse`. Scans can use Gemini's native PDF input. The owner reviews all fields and confirms the opening payment amount (`0` is preserved when explicitly provided; blank opening paid amounts require owner confirmation). Without an API key, a basic labeled extractor recognizes printed labels and leaves unknown values blank.
- **Money.** INR amounts use MySQL `DECIMAL(14,2)` columns and exact integer paise (`BigInt`). Outstanding equals invoice total minus opening verified paid minus subsequent verified payments (manual and Razorpay) plus verified refunds/chargeback reversals. Original payment records are preserved on refunds/disputes alongside `payment_reconciliations` adjustments, transactional invoice locks, and unique provider payment keys (`provider_account_id`, `provider_mode`, `provider_payment_id`).
- **Razorpay collection & webhooks.** DuesPilot creates Standard Payment Links with `notify: { sms: false, email: false }` and `reminder_enable: false`, verifies raw HTTP `X-Razorpay-Signature` webhooks (`POST /api/webhooks/razorpay`) and signed buyer redirects (`GET /api/payment-status`), confirms payment/refund status directly against Razorpay REST APIs, and synchronizes active links via a background worker.
- **Prioritization.** Eligible invoices are ranked by overdue days, an amount contribution capped at 40 points, a missed-promise boost of 40, and a five-point deduction for prior reminders.
- **Agent & Hybrid Engine.** Straightforward reminders, explicit invoice PDF resends, unambiguous payment link shares, and verified Razorpay partial/full payment acknowledgements execute deterministically via dynamic templates (`backend/templates.js`) at zero Gemini token cost. Complex, negated, disputed, commitment, or ambiguous replies invoke Gemini (`gemini-3.5-flash-lite`) with normalized thread quotes (`backend/normalize.js`), compact context, result caching, and classified retry/circuit-breaker protection (`backend/ai.js`). Sending emails and altering balances remain strictly governed by centralized communication policy (`backend/policy.js`) and ledger locks.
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

- `frontend/src/` contains the public site, buyer payment callback page (`PaymentStatus.jsx`), unified `Upload invoices` / manual entry modal (`Entry.jsx`), overview, invoices, conversation workspace and account/payment settings (`Settings.jsx`).
- `backend/schema.sql` defines the MySQL tables, ownership constraints, Razorpay payment link/webhook/reconciliation tables, upload batch state, audit records and balance views (`invoice_balances`, `live_invoice_balances`).
- `backend/razorpay.js` implements Standard Payment Link lifecycle, HMAC-SHA256 webhook and callback signature verification, API cross-checking, partial payment/refund/dispute reconciliation, and background recovery sync.
- `backend/ingest.js`, `backend/db.js`, `backend/ledger.js` and `backend/domain.js` implement universal file format detection, header/value normalization, Excel/CSV/PDF extraction, database access, financial and eligibility rules. `agent.js`, `mail.js` and `jobs.js` implement the adaptive loop, approval transport and scheduling.
- `backend/scripts/` contains database initialization, local backup migration, sample generation (`npm run db:seed`) and mailbox binding (`npm run db:bind-mailbox`).
- `tests/` contains unit (`domain.test.js`, `ingest.test.js`, `razorpay.test.js`), MySQL/API integration (`integration.js`, `transport.integration.js`, `upload.integration.js`, `razorpay.integration.js`), Playwright browser (`browser.js`) and opt-in live Gemini (`live-ai.js`) tests.

For a single-process local preview, run `npm run build`, set `FRONTEND_URL=http://localhost:5000`, then `npm start`. Express serves the compiled frontend and API together. `/health` checks database availability.

## Workforce

Open **Workforce** in the workspace navigation. Under **Workers**, download the Excel template, fill it with authorized contacts, upload it, review the rows and select **Import all**. CSV, XLS and XLSX files up to 3 MB and 1,000 workers per import are supported. Full name is required. An empty worker ID is generated automatically. Keep phone numbers as text and mark notification consent explicitly. Deactivation preserves the worker’s payment and communication history.

**Notifications** sends separate personalized messages to selected workers, a department or all eligible workers. Choose an English/Hindi template or write a custom message with `{name}`, `{department}` and `{company}`. The worker’s language controls standard templates. **Communication connections** shows live connection status, business number, and provider errors for Gmail, **WhatsApp Business Platform (Official Meta Cloud API)**, and **WhatsApp Web (Manual Linked Device)**. The connected Gmail account or verified WhatsApp Cloud API can send automatically. **Check Gmail connection** verifies SMTP and IMAP. A Gmail status of **Submitted** records SMTP acceptance. Recipient arrival requires separate confirmation.

For manual WhatsApp Web, open WhatsApp Web, choose **Linked devices → Link a device** on your phone and scan the official QR code. Each **Open chat** link prepares one worker’s message for you to send. The backend retains **Manual send required** and never sends automatically via WhatsApp Web. [WhatsApp Web](https://web.whatsapp.com/)

Automatic WhatsApp uses the official Meta WhatsApp Business Platform (`Cloud API`). You can connect either via **Workforce → Notifications → Connect WhatsApp API** (encrypted in MySQL with `Connect`, `Reconnect / Verify`, `Disconnect`, and `Send test message`) or via `WORKFORCE_WA_*` in `backend/.env`. Register approved English (`en`) and Hindi (`hi`) templates with the configured prefix (default `duespilot_`) followed by `welcome`, `meeting`, `holiday`, `deadline`, `salary`, `confirmation` or `general`. Use the wording in `backend/workforce/domain.js` and numbered parameters in the order they occur in each language, or test Meta's built-in `hello_world` template. Configure the messages webhook at `/api/webhooks/workforce-whatsapp` over public HTTPS with the verification token and app secret. Signed status events advance the recipient history (`Submitted` → `Sent` → `Delivered` → `Read`, or `Failed` with exact Meta error code/message and a **Retry** action for confirmed failures). [Meta template documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview)

**Payments** clearly distinguishes configured monthly salary expense, generated current-period payroll (`Not generated` until created), verified salary receipts, outstanding generated balance, and upcoming ungenerated payroll. Generating payroll creates fixed monthly salary records for active workers with a positive monthly salary who have joined. Check the outgoing bank or payment receipt before entering the amount, date and unique reference. The workspace owner attests to that evidence. Partial payments reduce the unpaid balance in integer paise. The form can send a confirmation to that worker. Bank transfers take place outside DuesPilot.

**Automation** has its own Autopilot switch, emergency pause, rule switches, default channel and workspace timezone. The initial timezone comes from `APP_TIMEZONE`. Autopilot generates current-month payroll and releases scheduled reminders while enabled. Turning it off leaves explicitly initiated communications available. Emergency pause stops new submissions across both paths. A provider can still complete a submission already in flight. For recurring reminders, the scheduler releases one overdue occurrence and advances to the next future local time. Keep the backend running for automatic execution.

The assistant accepts commands such as “Send a meeting reminder to all workers”, “Notify Rahul about tomorrow’s meeting”, “Schedule a meeting reminder to the Sales department for Monday at 10 AM” and “Show this month’s pending salaries”. Standard operations work offline from Gemini. Less structured message requests use the existing Gemini engine, with a separate workforce allowance of 12 logged requests per workspace per 24 hours.

For an existing installation, `npm run db:workforce` applies only the Workforce table definitions. The normal `npm run db:init` also includes them. Restart the backend after updating the code. Run the dedicated real-clock test with `DB_NAME=duespilot_workforce_clock_test` after initializing that separate schema. See the test report for verified results and live acceptance items.
