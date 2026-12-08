# DuesPilot AI

DuesPilot is an autonomous receivables and workforce workspace for small businesses. It helps an owner import invoices, prepare verified follow-ups, interpret buyer responses, reconcile payments, coordinate workers and understand cash commitments. The system records observable actions and asks for review when identity, money or delivery is uncertain.

## Challenge and workflow

This project addresses the Autonomous Systems challenge. Its recovery loop observes an overdue invoice, checks workspace policy and consent, prepares a reminder, routes an authorized delivery, processes the buyer response, verifies provider-backed outcomes and adapts the next follow-up from persisted state. Deterministic paths handle clear balance, invoice, payment-link, attendance and task instructions. Gemini interprets ambiguous content within bounded tool schemas.

## Core features

- Session-authenticated workspaces with CSRF and workspace isolation.
- PDF, CSV, XLS and XLSX invoice imports with review and exact INR ledger arithmetic.
- Gmail SMTP/IMAP and shared WhatsApp Web buyer and worker communication.
- Recovery approvals, buyer commitments, disputes, evidence PDFs and follow-up jobs.
- Razorpay Test or Live payment links, signed callbacks, polling, refunds and chargeback reconciliation.
- Worker import and management, tasks, progress review, mobile attendance, payroll records and notifications.
- AI Copilot, business reports, cash-flow intelligence and activity history.

## Architecture

```mermaid
flowchart LR
  UI[React + Vite] --> API[Express API]
  API --> DB[(MySQL)]
  API --> AI[Gemini]
  API --> Mail[Gmail]
  API --> WA[WhatsApp Web]
  API --> Pay[Razorpay]
  Phone[Worker browser] --> GW[Restricted attendance gateway]
  GW --> API
```

The frontend is React and CSS. The backend is Node.js, Express and MySQL. Google technology used is Gemini for bounded interpretation. Cloudflare Quick Tunnel is an independent optional transport for local attendance links. No production deployment URL is claimed here because none was verified in this audit.

## Security and financial safeguards

The server derives business scope from the session, validates requests with Zod, uses parameterized queries and exact paise arithmetic, and protects mutations with CSRF and origin checks. Provider callbacks require signatures and account, mode, link and payment identity checks. Test Mode records remain isolated from live balances. Incoming documents, email, WhatsApp and model output are treated as untrusted. Browser GPS cannot prove physical presence. See [SECURITY.md](SECURITY.md) and [agent design](docs/AGENT_DESIGN.md).

## Evidence and limitations

The checked baseline had 36 unit tests passing and the production Vite build passed. Two integration suites initially failed when run in parallel because of shared mutable provider fixtures. A serial rerun passed those suites. The final verification commands are in [docs/TESTING.md](docs/TESTING.md), and results are recorded only after execution on the final commit. No live Gmail, WhatsApp, Razorpay settlement, hosted deployment or public evaluator access is implied by fixture-based tests.

## Local setup

Requirements are Node.js 22.13+, MySQL 8 and a dedicated application schema. Copy `backend/.env.example` to `backend/.env` without committing credentials, set `DB_*` and a random `SESSION_SECRET` of at least 32 characters, then run:

```powershell
npm ci
npm run db:init
npm run dev:local
```

Open `http://localhost:5173`. For a production bundle use `npm run build` and `npm start`. The full launcher is `npm run dev`, which may create a restricted temporary attendance tunnel. Keep `LIVE_EMAIL_ENABLED=false` and provider keys empty for local tests.

## Quality commands

```powershell
npm test
$env:DB_NAME='duespilot_audit_1209_test'
npm run db:qa
npm run test:integration
npm run test:browser
npm run test:accessibility
npm run lint
npm run format:check
npm run build
```

Use only a fresh local schema ending in `_qa` or `_test` for integration and browser checks. Do not point tests at the owner’s business database.

## Documentation

[Requirements](docs/REQUIREMENTS.md) · [Architecture](docs/ARCHITECTURE.md) · [Agent design](docs/AGENT_DESIGN.md) · [Database](docs/DATABASE.md) · [API reference](docs/API_REFERENCE.md) · [Testing](docs/TESTING.md) · [Traceability](docs/TRACEABILITY.md) · [Deployment assessment](DEPLOYMENT.md) · [Security](SECURITY.md)

## Deployment and submission

The latest isolated serial integration run passed 50/50 subtests, with 36/36 unit tests, browser regression, accessibility checks, build, focused lint, formatting and synthetic benchmarks also passing. Cloud Run is a possible next target for the Express service, subject to private MySQL connectivity, Secret Manager configuration, durable WhatsApp session storage, a single scheduler and stable HTTPS. See [DEPLOYMENT.md](DEPLOYMENT.md). Repository branch count, size, eligibility, organizer authorization, public deployment and external posts require owner and organizer action. No external submission or public post was made by this audit.

## License

No license is declared in the repository. Add one only after the owner confirms the intended terms.
