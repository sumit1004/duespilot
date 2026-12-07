# DuesPilot AI — Project Context

## 1. Project Name and Purpose

- **Name:** DuesPilot AI
- **Tagline:** *Businesses should chase growth, not payments.*
- **Category:** Autonomous AI Systems (Hackathon MVP structured for SaaS evolution)
- **Purpose:** An autonomous AI-powered receivables and payment recovery assistant tailored for Indian MSMEs, wholesalers, small businesses, freelancers, and service providers.

## 2. Real-World Problem

Small business owners manually track pending invoices, identify overdue payments, write follow-ups, parse buyer email replies, resend lost PDFs, track promised dates, handle disputes, verify receipts, and assemble evidence for unresolved dues. DuesPilot AI replaces that repetitive manual workflow with a closed-loop recovery system while keeping final financial and external-communication authority with the business owner.

## 3. Locked Technology Stack

Do not replace or add competing frameworks (no Tailwind CSS, TypeScript, Next.js, Python, MongoDB, Firebase, or Supabase):

- **Frontend:** React 19 (`react`, `react-dom`), Vite 8, JavaScript/JSX, Pure CSS (`frontend/src/styles.css`), React Router 7 (`react-router-dom`), `lucide-react` icons.
- **Backend:** Node.js (`>=22.13`, ESM), Express 5 (`express`), Zod 4 (`zod`), `helmet`, `express-rate-limit`, `express-session`, `bcryptjs`, `multer`, `node-cron`.
- **Database:** External MySQL 8.0+ Server via `mysql2/promise` connection pool (`backend/db.js`).
- **AI:** Google Gemini API via `@google/genai` (structured JSON extraction + function calling).
- **Email:** Gmail SMTP (`nodemailer`, TLS port 465) and Gmail IMAP (`imapflow` + `mailparser`, TLS port 993), plus Simulated mode for demos/testing.
- **Documents & Data:** `pdf-parse` (text PDF extraction), `pdfkit` (PDF generation for samples & evidence reports), `csv-parse` (CSV import preview/validation), `xlsx` (`0.20.3` from official SheetJS CDN tarball for XLSX/XLS parsing).
- **Testing:** `node --test`, `supertest`, `@playwright/test`.

## 4. Current Architecture

- **Frontend (`frontend/src/`):** Served by Vite on `127.0.0.1:5173` in development (proxying `/api` to `127.0.0.1:5000`), or statically by Express from `frontend/dist/` in production (`npm start`).
- **API & Auth (`backend/server.js`, `backend/auth.js`, `backend/routes.js`):** Single Express app serving REST APIs under `/api/*` and `/health`, backed by server-side MySQL sessions (`sessions` table) and CSRF token (`X-CSRF-Token`) + origin validation.
- **Background Scheduler (`backend/jobs.js`):** Runs inside the backend process via `node-cron` (default every `EMAIL_SYNC_INTERVAL_SECONDS=30`), using MySQL advisory locks (`GET_LOCK`) to recover stale interrupted runs, sync Gmail IMAP for live-bound workspaces, analyze pending incoming replies, and process due reminder/commitment tasks.
- **Database (`backend/db.js`, `backend/schema.sql`):** Connects directly to the external MySQL Server configured in `backend/.env` (shared with MySQL Workbench). No bundled or secondary runtime database is used.

## 5. Existing Implemented Features

Verified directly in the current codebase:

- **Authentication & Workspaces (`backend/auth.js`, `backend/demo.js`, `frontend/src/Public.jsx`):**
  - Signup (creates `users`, `businesses`, `business_settings` in a transaction, bcrypt cost 12 password hashing), login, logout, and password change.
  - One-click **Explore Demo** creates an isolated demo workspace seeded with 9 fictional invoices, PDFs, drafts, commitments, payments, and simulated replies, plus **Reset demo data**.
- **Dashboard (`frontend/src/Workspace.jsx`, `/api/dashboard/summary`):**
  - Displays live database totals (`outstanding`, `overdue`, `recovered`) from the `invoice_balances` SQL view, attention queue (`Pending` approvals + non-reminder/commitment pending `followup_tasks`), upcoming commitments, recent agent activity, and AI agent pause/resume/run controls.
- **Invoice Management (`frontend/src/Entry.jsx`, `frontend/src/Detail.jsx`, `backend/ingest.js`, `backend/ledger.js`, `backend/files.js`):**
  - Unified **Upload Invoices** experience (`+ Add Invoice`) supporting single or mixed multi-file drag-and-drop and selection across **PDF (`.pdf`)**, **CSV (`.csv`)**, **Excel (`.xlsx`)**, and **Legacy Excel (`.xls`)** (up to 10 files, 10 MB per file, 50 MB total, 500 records/batch), alongside **Enter invoice manually**.
  - Automatic magic-byte format detection, CSV delimiter detection (comma, semicolon, tab), multi-worksheet filtering (skipping `Instructions`, `Summary`, `Expected Results`, `Test Cases`), deterministic header normalization & alias mapping (plus optional single-call Gemini mapping fallback for unfamiliar headers), exact date/amount normalization, and per-file retry/removal.
  - Combined editable preview with human-friendly validation messages, cross-file & workspace duplicate detection (never flagging missing/empty numbers as duplicates), and explicit owner confirmation of `opening_paid` before saving (`POST /api/invoices/upload/preview`, `POST /api/invoices/upload/confirm`).
  - Edit invoice (locks `number`, `total`, `opening_paid` once emails or payments exist), pause/resume reminders, archive invoice, upload/preview/download supporting documents (`documents` table `MEDIUMBLOB`).
  - Record verified payments (partial/full, transactional `FOR UPDATE` lock, `request_key` idempotency, unique transaction reference per invoice, optional receipt upload). Full payment cancels pending follow-up tasks and closes recovery.
  - Export downloadable Evidence PDF (`GET /api/invoices/:id/evidence`) via `pdfkit`.
- **Inbox & Approvals (`frontend/src/Detail.jsx`, `backend/mail.js`, `backend/transport.js`):**
  - View conversations filtered by All / Needs approval / Needs review.
  - Edit (versioned optimistic concurrency), reject, or approve pending email drafts (`approvals` table).
  - Simulated mode supports injecting synthetic buyer replies in the UI (`POST /api/inbox/:id/reply`).
  - Gmail mode supports IMAP inbox sync (`POST /api/inbox/sync`) and reconciling `Uncertain` SMTP submissions (`Found in Sent` / `No submission found`).
- **Settings (`frontend/src/Settings.jsx`):**
  - Configure business name, active status, reminder interval (1–90 days), max reminders (1–10), tone (`Professional`, `Friendly`, `Firm`), language (`English`, `Hindi`), test SMTP/IMAP login (`POST /api/settings/test-email`), change password, and reset demo data.

## 6. Planned / MVP Limitations

- Multi-user / role-based team accounts per business (currently 1 user per business: `businesses.user_id` is `UNIQUE`).
- Multi-currency support (currently INR-only).
- Self-serve per-tenant Gmail OAuth (currently a single mailbox configured in `backend/.env` and bound to one verified business ID via `npm run db:bind-mailbox -- <workspace-id>`).
- Additional languages beyond English and Hindi.
- Cloud hosting / multi-instance worker architecture (currently runs locally on `127.0.0.1`).

## 7. Complete User Workflow

1. User signs up, logs in, or clicks **Explore Demo**.
2. User enters `/app/overview` (only 3 primary nav items: **Overview**, **Invoices**, **Inbox**; **Settings** in profile menu).
3. User adds an invoice manually, via PDF extraction, or via CSV import and confirms opening paid amount.
4. System computes exact outstanding balance (`invoice_balances`) and overdue days (`Asia/Kolkata`).
5. AI agent (`POST /api/agent/run` or background scheduler) analyzes eligible overdue invoices and creates a pending draft (`approvals`).
6. Owner reviews, optionally edits, and explicitly approves the draft.
7. Application delivers the email via Gmail SMTP (or records Simulated send) and stores `emails.message_id`.
8. Buyer replies via email; `ImapFlow` + `mailparser` (or simulated reply in demo) stores the incoming email (`analysis='Pending'`).
9. Gemini analyzes the buyer reply and executes validated backend tools (`save_payment_commitment`, `create_email_draft`, `create_dispute_review`, `request_payment_verification`, `create_clarification_task`, etc.).
10. Owner verifies actual payment receipt via **Record payment**; ledger updates transactionally and closes recovery when balance reaches `0.00`.

## 8. AI Agent Workflow

**Closed loop:** `Observe → Plan → Execute → Evaluate → Remember → Adapt` (`backend/agent.js`):
- Acquires per-invoice advisory lock (`duespilot:agent:<invoiceId>`), records `agent_runs` row, sends invoice state, history, preferences, and eligibility to Gemini (`temperature: 0.2`) with 13 Zod-defined function declarations:
  - Read: `get_invoice_details`, `get_overdue_invoices`, `get_buyer_history`, `find_invoice_document`
  - Act: `create_email_draft`, `save_payment_commitment`, `schedule_followup`, `pause_reminders`, `request_payment_verification`, `create_dispute_review`, `create_clarification_task`, `generate_evidence_report`, `record_agent_activity`
- Loops up to 7 model turns, validates every tool call with Zod + `reminderBlock` + business ownership inside a transaction, logs `agent_actions`, prevents duplicate identical calls in a run, and marks failed/rate-limited runs as `Review` + `Clarification` task for the owner.

## 9. Email Integration Architecture

- **Transport selection (`backend/transport.js`):** Live `Gmail` transport requires `!s.demo`, `LIVE_EMAIL_ENABLED === 'true'`, `EMAIL_USER`, `EMAIL_APP_PASSWORD`, and `businesses.mailbox === EMAIL_USER`. All other workspaces (and all demos) use `Simulated`.
- **Recipient allowlist:** Live sends and IMAP imports check `ALLOWED_BUYER_EMAILS`.
- **Sending (`backend/mail.js`):** Uses two-phase transaction (`Pending` -> `Sending` -> `Accepted` / `Uncertain`). Network failures after SMTP send transition drafts to `Uncertain` to block duplicate sends until reconciled by the owner.
- **Receiving (`backend/mail.js`):** Tracks `email_sync_state` (`uid_validity`, `last_uid`), matches incoming replies via `In-Reply-To`/`References` against outgoing `message_id` or exact regex boundary match on `invoice.number` from the expected buyer address; ambiguous multi-invoice matches create `Clarification` tasks.

## 10. Database Architecture

- **Engine & Access:** External MySQL 8.0+ Server (`backend/db.js`, `mysql2/promise` pool with `connectionLimit: 16`, UTC session timezone `+00:00`, `utf8mb4`, `dateStrings: true`, prepared statements via `.execute()`).
- **Schema (`backend/schema.sql`):** 19 InnoDB tables (`users`, `businesses`, `business_settings`, `buyers`, `invoices`, `documents`, `payments`, `emails`, `email_documents`, `approvals`, `email_reconciliations`, `payment_commitments`, `followup_tasks`, `agent_runs`, `agent_actions`, `email_sync_state`, `sessions`, `upload_batches`, `upload_batch_files`) + 1 view (`invoice_balances`).
- **Financial Integrity:** Amounts stored as `DECIMAL(14,2)`, arithmetic validated in integer paise (`BigInt` in `backend/domain.js`), transactional `FOR UPDATE` row locks, `request_key` idempotency, and `CHECK` constraints.
- **Initialization:** `npm run db:init` (`backend/scripts/init.js`) ensures the configured database exists and executes `schema.sql` idempotently.

## 11. Important Security Rules

- **Human-in-the-loop:** AI tools cannot send external emails (`create_email_draft` only) and cannot record or alter verified payments.
- **Untrusted inputs:** Buyer emails, attachments, and PDF text are explicitly framed as untrusted data; tool arguments are strictly validated server-side with Zod and ownership scoping (`business_id`).
- **Auth & Sessions:** Bcrypt-hashed passwords (cost 12), HTTP-only `SameSite=Lax` cookies backed by MySQL `sessions`, `X-CSRF-Token` validation, strict `FRONTEND_URL` origin check, and rate limiting.
- **Secrets:** Never commit `.env`, `.local/`, `private/`, or print passwords, `SESSION_SECRET`, `GEMINI_API_KEY`, or `EMAIL_APP_PASSWORD` in logs, prompts, or responses.

## 12. UI Design Principles

- Clean green (`#087F5B`) and white fintech SaaS aesthetic (`frontend/src/styles.css`).
- Three primary protected navigation links (**Overview**, **Invoices**, **Inbox**); **Settings** sits in the sidebar account menu.
- Non-technical, owner-friendly language: hide protocol, SQL, and prompt mechanics behind clear business states and explicit confirmation checkboxes.

## 13. Development Constraints

- Keep the locked technology stack unchanged.
- Preserve existing REST API contracts, database schema constraints, financial precision rules, and security boundaries.
- Keep external email delivery disabled (`LIVE_EMAIL_ENABLED=false`) and use an isolated test database (`DB_NAME`) when running automated integration/browser write tests.

## 14. Current Known Issues / Operational Notes

- `backend/.env` must hold valid MySQL credentials (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) matching the running MySQL Server (managed in MySQL Workbench).
- An isolated test database should be configured via environment override (`DB_NAME`) before running `npm run test:integration` or `npm run test:browser` so test fixtures do not mix with live workspace data (and note `tests/browser.js` requires Playwright Chromium or Chrome/Edge).
