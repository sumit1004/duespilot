# DuesPilot AI

DuesPilot AI is a local receivables workspace for small businesses. Import an invoice, confirm its opening balance, review a Gemini-prepared email, track the buyer's response and record money the seller has verified receiving. Each invoice keeps its ledger, correspondence, commitments, reviews and evidence together.

## Start this checkout

Use Node.js 24 LTS and MySQL 8.0 or newer. The frontend, API and scripts share the root npm installation. Run commands from the DuesPilot directory.

```sh
npm ci
npm run dev
```

Open [DuesPilot on localhost](http://localhost:5173). Choose **Explore Demo** for a private workspace containing nine fictional invoices. Choose **Get Started Free** for an empty business account. A new demo has its own database records and server-side session. Use **Account → Settings → Reset demo data** to restore its example invoices. Returning to Explore Demo creates another workspace.

This checkout has a provisioned MySQL instance on loopback port 33317. Its files live in the ignored `.local/mysql/` directory. With `LOCAL_MYSQL_INSTANCE=true`, the application uses that instance, its generated dedicated credentials and pinned RSA public key. The independent instance does not require the password for a system MySQL service. Keep this directory to retain the data. The frontend uses Vite on 5173 and proxies API requests to Express on 5000.

## Set up a fresh checkout

### Independent local MySQL

Install MySQL Server and Node.js. The Windows bootstrap recognizes the standard MySQL Server 8.0 installation. On other systems, put `mysqld` on PATH or set `MYSQLD_PATH` to its absolute path. Before creating a backend environment file, run:

```sh
npm ci
npm run db:local
npm run db:init
npm run db:seed
npm run dev
```

The bootstrap creates the project database, generates local credentials and a session secret, and writes `backend/.env` only when it does not already exist. It keeps the system service and its data directory separate. The seed command writes the downloadable example PDF and CSV. Browser demo creation seeds a fresh business inside a transaction.

### Existing MySQL service

Have a database administrator create a UTF-8 database and a dedicated local account. Replace the password placeholder privately during provisioning.

```sql
CREATE DATABASE duespilot CHARACTER SET utf8mb4;
CREATE USER 'duespilot_user'@'127.0.0.1' IDENTIFIED BY '<generated-password>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES,
      CREATE VIEW, SHOW VIEW ON duespilot.* TO 'duespilot_user'@'127.0.0.1';
```

Copy `backend/.env.example` to `backend/.env` only if the latter is absent. Set the database fields and a random session secret of at least 32 characters. Omit `LOCAL_MYSQL_INSTANCE` or set it to `false` for this setup. For MySQL caching-SHA2 authentication on a plain local connection, set `DB_SERVER_PUBLIC_KEY_FILE` to the trusted server RSA public-key file provided by the database administrator. Run `npm run db:init`, then `npm run dev`. Initialization creates missing tables and refreshes the balance view.

## Configuration

Edit backend settings locally and restart the API to apply them.

- **Database and sessions.** `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` and `SESSION_SECRET` configure a standard installation. `FRONTEND_URL` is the permitted origin. `COOKIE_SECURE=true` is for an HTTPS deployment behind a trusted local reverse proxy. HTTP development uses HTTP-only, SameSite cookies with a server-side MySQL session.
- **Gemini.** Set `GEMINI_API_KEY` and a model available to your free-tier project in `GEMINI_MODEL`. The example uses `gemini-3.1-flash-lite`. The model must support document inputs, JSON output and function calling. The installed SDK is `@google/genai`. Choose an unbilled project and synthetic data for the hackathon. Free-tier capacity and model availability vary. [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing) · [Structured output](https://ai.google.dev/gemini-api/docs/structured-output) · [Function calling](https://ai.google.dev/gemini-api/docs/function-calling)
- **Gmail.** `EMAIL_USER` and `EMAIL_APP_PASSWORD` belong to a dedicated Gmail test mailbox. The connector pins Gmail SMTP to TLS port 465 and IMAP to TLS port 993. `LIVE_EMAIL_ENABLED` defaults to false. `ALLOWED_BUYER_EMAILS` is a comma-separated list of approved test recipients.
- **Recovery policy.** Calendar logic uses Asia/Kolkata. The defaults are a three-day interval and three reminder attempts. `DEFAULT_FOLLOWUP_DAYS` and `MAX_FOLLOWUP_ATTEMPTS` initialize new businesses. Each owner can adjust these settings, tone and language. The background interval defaults to 30 seconds via `EMAIL_SYNC_INTERVAL_SECONDS`. Owner approval is mandatory in all modes.
- **PDF fonts.** Reports use available system fonts for Hindi. On Linux install Noto Sans Devanagari or set `PDF_FONT_PATH` and `PDF_BOLD_FONT_PATH` to suitable local font files.

## Connect and exercise a dedicated live mailbox

1. Sign up for a regular business workspace. In **Account → Settings**, note its workspace ID. Verify the intended owner locally.
2. Enable two-step verification on the dedicated Gmail account and create a Google App Password. Configure the mailbox address and App Password in the backend environment.
3. Add only authorized test recipient addresses to `ALLOWED_BUYER_EMAILS`. Set `LIVE_EMAIL_ENABLED=true`. Run the local administrator command below with the verified numeric workspace ID.
4. Restart the backend. In Settings, confirm **Gmail** and choose **Test SMTP and IMAP**. These checks authenticate independently. The local command `npm run test:mail` performs a connection-only diagnostic without opening the inbox.
5. Add an overdue synthetic invoice addressed to an allowlisted test recipient. Run analysis, inspect the recipient, attachment, amount and message, then choose **Approve & send**. Successful submission means Gmail SMTP accepted the message.
6. Reply from that buyer mailbox in the same thread. Use **Sync inbox** or leave the server running for the next scheduled check. Open the invoice to inspect the stored reply, tool activity and resulting action.

```sh
npm run db:bind-mailbox -- <workspace-id>
```

The live connector serves one explicitly authorized business. Signup email addresses confer no mailbox rights. Other workspaces use simulated transport. Demo workspaces always simulate email, even when live sending is enabled elsewhere. A changed transport, stale draft version, changed buyer, changed balance or ineligible reminder blocks submission. An uncertain SMTP result is held for reconciliation against the dedicated Sent mailbox. The owner can resolve it in the invoice timeline. There is no automatic resend.

## Invoice and recovery rules

- **Input.** Add an invoice manually, review fields extracted from a PDF, or preview a CSV before importing valid rows. Each business has unique invoice numbers. Original PDFs and supporting files are stored privately in MySQL. The sample [PDF invoice](frontend/public/samples/sample-invoice.pdf) and [CSV template](frontend/public/samples/invoices.csv) are fictional.
- **Extraction.** Text PDFs use pdf-parse. A scan can use Gemini's native PDF input. The owner reviews all fields and confirms the opening payment amount. With no key, a labeled basic extractor recognizes printed field labels and leaves unknown values blank.
- **Money.** INR amounts use MySQL DECIMAL columns. Node compares exact integer paise. Outstanding equals invoice total minus opening verified paid minus later verified payments. A transactional invoice lock, payment idempotency key and unique nonempty transaction reference protect the ledger. Partial payments invalidate pending drafts. Full payment closes recovery and cancels open tasks.
- **Prioritization.** Eligible invoices are ranked by overdue days, an amount contribution capped at 40 points, a missed-promise boost of 40, and a five-point deduction for prior reminders. A due-today invoice is current. Holds, disputes, pending approvals, verification, commitments, limits and intervals govern draft eligibility.
- **Agent.** Each run retrieves invoice context, history, preferences, commitments and reviews. Gemini selects from thirteen server-defined tools. The backend validates arguments and ownership, executes the operation, records its result and returns the result to Gemini. Runs stop after seven model turns. The owner sees brief action summaries. Sending emails and recording verified payments are outside the model's toolset.
- **Replies.** Document requests can produce a draft with the original PDF. Claims and disputes create reviews. Explicit promises create dated commitments and verification tasks. Ambiguous replies go to the owner. A failed integration leaves its reply and error available for review. Run analysis again after correcting the integration.
- **Inbox.** Synchronization tracks mailbox UID validity, the processed UID and message IDs. It uses the expected sender together with a stored thread reference or an exact invoice reference. Ambiguous associations create reviews. Supported incoming attachments stay with their matched invoice.
- **Evidence.** An evidence PDF includes the verified ledger, documents, communication history, buyer commitments, open reviews and available agent summaries. It is a factual business record. The application does not collect funds or file claims.
- **Dashboard totals.** Outstanding and overdue include active invoices. Recovered includes verified payment records entered in DuesPilot, including records on archived invoices. Opening paid amounts are displayed separately. Archiving preserves records and ends active follow-up.

## Three-minute demonstration

1. **0:00–0:40** — Choose Explore Demo. Open the Forma Studio review from Overview. Inspect the original PDF and pending email. Edit the draft, then choose **Approve simulation**.
2. **0:40–1:40** — In its conversation, enter a custom buyer reply such as “Please resend the invoice. We will pay INR 20000 on [a specific future date].” With Gemini configured, inspect the resulting commitment, attached draft and activity. The balance stays unchanged.
3. **1:40–2:30** — Use **Record payment** to enter a verified partial receipt. Check the outstanding balance and the updated history. Record the verified remainder to demonstrate closure and reminder cancellation.
4. **2:30–3:00** — Export the evidence PDF. Return to Overview and inspect the verified recovered amount. The Inbox and Settings identify the transport throughout the demo.

## Verification

Run the database initialization before integration tests. The browser check uses a production build, a temporary loopback server, headless Chromium and disposable business records. Set `BROWSER_PATH` to a local Chrome or Edge executable, or install Playwright Chromium with `npx playwright install chromium`.

```sh
npm test
npm run test:integration
npm run build
npm run test:browser
```

The unit suite checks dates, exact arithmetic, eligibility, matching and validation. The MySQL/API suite covers signup, password hashing, session boundaries, uploads, invoice correction, CSV validation, draft versioning, concurrent payments, evidence generation, demo reset and persistent follow-ups. SMTP and IMAP protocol fixtures exercise acceptance, uncertain submission, message matching, UID changes and deduplication. The browser suite exercises creation, payment entry, draft approval, settings, downloads, signup and narrow screens. Screenshots are written under ignored `test-results/`.

Optional provider checks consume the configured services. The Gemini check uploads generated fictional invoice information, runs real function calls, verifies database effects and removes its temporary business. The Gmail check verifies login only.

```sh
npm run test:ai
npm run test:mail
```

## Project layout and operation

- `frontend/src/` contains the public site, forms, overview, invoices, conversation workspace and account settings.
- `backend/schema.sql` defines the MySQL tables, ownership constraints, audit records and balance view.
- `backend/ledger.js` and `backend/domain.js` implement financial and eligibility rules. `agent.js`, `mail.js` and `jobs.js` implement the adaptive loop, approval transport and scheduling.
- `backend/scripts/` contains initialization, sample generation and local administrator tools. `tests/` contains deterministic, browser and opt-in live checks.

For a single-process local preview, run `npm run build`, set `FRONTEND_URL=http://localhost:5000`, then `npm start`. Express serves the compiled frontend and API together. The `/health` endpoint checks database availability.

The scheduler runs while the backend process is online. Due tasks persist in MySQL through restarts. This MVP supports one owner per business, INR, a single authorized test mailbox and English/Hindi communication. It relies on seller verification for payments and human review of model output. Live SMTP submission and the arrival of an actual buyer reply require an authorized workspace and recipient. Keep database files, private uploads, credentials and session secrets out of source control.

