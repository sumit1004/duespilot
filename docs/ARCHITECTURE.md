# Architecture

## Context

```mermaid
flowchart LR
  Browser --> React[React/Vite UI]
  React --> API[Express API]
  API --> MySQL[(MySQL)]
  API --> Gemini[Gemini]
  API --> Gmail[Gmail SMTP/IMAP]
  API --> WA[WhatsApp Web]
  API --> Razorpay[Razorpay Test or Live]
  Worker[Attendance browser] --> Gateway[Attendance gateway]
  Gateway --> Attendance[Attendance handlers]
  Attendance --> MySQL
```

The project is one Node.js process serving the API, compiled frontend and scheduled jobs. `scripts/dev.js` coordinates local schema initialization, Vite, the restricted attendance gateway and an optional Cloudflare Quick Tunnel. MySQL stores sessions, invoices, documents, ledger entries, communications, agent actions, workforce records and scheduled state.

## Components

- `frontend/src` contains route-level React views and shared request helpers.
- `backend/server.js` applies Helmet, rate limits, JSON limits, webhook raw-body handling, session authentication and static frontend serving.
- `backend/routes.js` owns receivables, imports, documents and invoice APIs. `ledger.js`, `mail.js`, `razorpay.js` and `whatsappRecovery.js` own business workflows.
- `backend/agent.js` combines deterministic recovery actions with bounded Gemini interpretation. `operations.js` contains Copilot, reports, cash flow, tasks and attendance.
- `backend/workforce` contains workers, payroll, notification scheduling, attachments and the shared WhatsApp Web session.
- `backend/attendanceGateway.js` is intentionally a reduced public surface. It does not mount owner routes or authentication. Its attendance endpoints import the handlers from `operations.js` and access the same database-backed services directly rather than proxying through a private HTTP API.

## Failure handling

Transactions protect ledger changes. Idempotency keys, unique provider identifiers and advisory locks protect repeated jobs. AI failures are classified, bounded and persisted for review. Provider submissions with uncertain outcomes are not blindly retried.

## Trade-offs

The monolith keeps financial transactions close to their MySQL boundaries and simplifies local operation. It requires one scheduler-enabled backend and persistent storage for WhatsApp profiles. Cloud Run requires a separately managed MySQL connection, stable secret storage, durable session strategy and a deliberate scheduler design before production use.
