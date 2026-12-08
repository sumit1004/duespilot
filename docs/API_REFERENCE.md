# DuesPilot HTTP reference

[Server and mount order](../backend/server.js) · [Session middleware](../backend/auth.js) · [Database](DATABASE.md)

Use the same origin as the frontend. Paths below include the mount point. Send JSON (2 MiB main server limit) unless marked multipart or raw. A field ending in `?` is optional. A request with no fields can use `{}`. IDs belong to the authenticated business. Never accept a workspace selector from a document or message.

Successful calls usually return HTTP 200 with a JSON object or array. Creation may return 201. Files and webhook handshakes use their own media types. A draft or queued result does not prove delivery. The main API generally returns `{"error":"…"}` for malformed JSON (400), missing sign-in (401), failed origin, CSRF or permission checks (403), missing resources (404), conflicts including stale state (409), expired requests (410), size limits (413), validation (422), throttling (429) and server failures (500). Provider callbacks can return a domain status in JSON or a plain HTTP error. Check the response body before updating the UI.

## Public probes, callbacks and worker links

These routes precede owner authentication. Do not put owner cookies or API secrets in callback links.

| Method and path                       | Input                                                                                                                                                                     | Result                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| GET /health/live                      | None                                                                                                                                                                      | Process status                               |
| GET /health                           | None                                                                                                                                                                      | Readiness after a MySQL query                |
| GET /health/ready                     | None                                                                                                                                                                      | Same readiness probe                         |
| GET /health/attendance                | Gateway only                                                                                                                                                              | Process status and service name              |
| POST /api/webhooks/razorpay           | Raw JSON up to 1 MiB, X-Razorpay-Signature                                                                                                                                | Signed event ingestion and deduplication     |
| GET /api/payment-status               | Query fields razorpay_payment_link_id, razorpay_payment_link_reference_id, razorpay_payment_link_status, razorpay_payment_id, razorpay_signature, or scoped receipt/token | Callback verification and payment state      |
| GET /api/payment-status/receipt       | Query token or receipt                                                                                                                                                    | Scoped status, potentially pending           |
| GET /api/webhooks/workforce-whatsapp  | hub.mode=subscribe, hub.verify_token, hub.challenge                                                                                                                       | Plain challenge on match                     |
| POST /api/webhooks/workforce-whatsapp | Raw JSON up to 128 KiB, X-Hub-Signature-256                                                                                                                               | Signed Meta status updates                   |
| POST /api/attendance/context          | token (64 lowercase hexadecimal characters)                                                                                                                               | Company, worker name and action              |
| POST /api/attendance/location         | token, lat, lng, accuracy in metres, timestamp in epoch milliseconds                                                                                                      | One-time challenge for WhatsApp confirmation |

The [attendance gateway](../backend/attendanceGateway.js) also exposes those two attendance POSTs with a 32 KiB JSON limit. Its GET surface is `/health/attendance`, `/attendance` (with optional trailing slash), `/mark.svg` and static `/assets/`. It has no owner API. A valid position alone cannot record attendance.

## Sessions

First GET `/api/auth/me` and retain the signed `duespilot.sid` cookie. Send its returned `csrf` value as `X-CSRF-Token` for all following mutations, including login and signup. Use the newly returned token after session regeneration. Browser origins must be permitted. All subsequent sections require an authenticated owner and the server resolves `req.b` from the session.

| Method and path                | Input                                    | Result                      |
| ------------------------------ | ---------------------------------------- | --------------------------- |
| GET /api/auth/me               | None                                     | user (nullable), csrf       |
| POST /api/auth/signup          | name, business, email, password, confirm | 201 profile and new session |
| POST /api/auth/login           | email, password                          | Profile and new session     |
| POST /api/auth/logout          | Owner                                    | Destroyed session, ok       |
| POST /api/auth/change-password | Owner, current, password                 | Profile and new session     |

Signup passwords require a letter and digit, 10–64 characters, up to 72 UTF-8 bytes. Confirmation must match.

## Recovery and configuration

[Router](../backend/routes.js) · [Policy](../backend/policy.js)

| Method and path                             | Input → result                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /api/dashboard/summary                  | Workspace metrics                                                                                                                                         |
| GET /api/dashboard/actions                  | Approvals and review queue                                                                                                                                |
| GET /api/dashboard/activity                 | Activity list                                                                                                                                             |
| GET /api/agent/activity                     | Same list                                                                                                                                                 |
| POST /api/agent/pause                       | Disable recovery → ok                                                                                                                                     |
| POST /api/agent/resume                      | Enable recovery → ok                                                                                                                                      |
| POST /api/agent/run                         | invoice_id?, intent? (Clarification requires review) → run result. Omit ID to pick an eligible overdue invoice                                            |
| GET /api/settings                           | Configuration view                                                                                                                                        |
| PATCH /api/settings                         | name, active, interval_days (1–90), max_reminders (1–10), tone, language, recovery_mode?, autopilot_paused? → settings                                    |
| POST /api/settings/autopilot                | recovery_mode? (manual or automatic), autopilot_paused? → settings                                                                                        |
| GET /api/settings/ai                        | AI settings and diagnostics                                                                                                                               |
| POST /api/settings/ai/test                  | Connection result                                                                                                                                         |
| POST /api/settings/ai/refresh-models        | Models and AI state                                                                                                                                       |
| POST /api/settings/ai/retry-jobs            | Requeued work and AI state                                                                                                                                |
| POST /api/settings/test-email               | Mailbox connectivity                                                                                                                                      |
| POST /api/settings/send-test                | address, key (UUID), confirmed=true → external mail test result                                                                                           |
| GET /api/settings/payments                  | Payments configuration                                                                                                                                    |
| PATCH /api/settings/payments                | allowPartialPayments?, linkExpiryDays? (1–90), autoAttachPaymentLink?, autoAcknowledgePayment?, defaultInvoiceEnvironment? (test or live) → configuration |
| POST /api/settings/payments/test-connection | Provider result                                                                                                                                           |
| POST /api/settings/payments/sync            | Reconciliation and updated settings                                                                                                                       |

## Receivables and documents

[Invoice schema](../backend/domain.js) · [Upload parser and limits](../backend/ingest.js)

Synthetic invoice body for a QA workspace, using exact INR decimal strings and ISO dates. The same fields apply on edit. Optional fields include phone, whatsapp_consent, preferred_channel (gmail, whatsapp or both), notes, currency (INR) and document_id. WhatsApp requires a valid number and consent. The due date cannot precede issue. Opening payments cannot exceed the positive total.

```json
{
  "number": "FIXTURE-001",
  "buyer": "Example Workshop",
  "email": "buyer@example.invalid",
  "issued": "2026-01-01",
  "due": "2026-01-10",
  "total": "1200.50",
  "opening_paid": "0.00",
  "confirmed": true,
  "is_test": true
}
```

| Method and path                                                | Input → result                                                                                                                          |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| GET /api/invoices                                              | Invoice list                                                                                                                            |
| POST /api/invoices                                             | Invoice → 201 with id                                                                                                                   |
| GET /api/invoices/:id                                          | Detail, history and related records                                                                                                     |
| PATCH /api/invoices/:id                                        | Invoice → ok                                                                                                                            |
| DELETE /api/invoices/:id                                       | Delete invoice → ok                                                                                                                     |
| DELETE /api/invoices                                           | Delete eligible workspace invoices → deleted count                                                                                      |
| POST /api/invoices/bulk-delete                                 | ids (1–500) → deletion result                                                                                                           |
| POST /api/invoices/extract                                     | Multipart PDF file → extracted fields and document_id                                                                                   |
| POST /api/invoices/import                                      | Multipart file → preview, or confirmed=true, is_test?, rows of invoices → creation result                                               |
| POST /api/invoices/upload/preview                              | Multipart files or file, batch_id? → batch and evaluated records                                                                        |
| GET /api/invoices/upload/batches/:batchId                      | Current batch preview                                                                                                                   |
| POST /api/invoices/upload/batches/:batchId/files/:fileId/retry | Reprocess stored file → preview                                                                                                         |
| DELETE /api/invoices/upload/batches/:batchId/files/:fileId     | Remove staged file → preview                                                                                                            |
| POST /api/invoices/upload/confirm                              | batch_id (UUID), confirmed=true, request_key?, is_test?, rows (each with record_id, invoice fields and confirmed=true) → import outcome |
| POST /api/invoices/:id/environment                             | is_test, confirmed=true, reason? → guarded reclassification                                                                             |
| POST /api/invoices/:id/test-copy                               | confirmed=true → isolated test copy                                                                                                     |
| PATCH /api/invoices/:id/preferences                            | phone?, whatsapp_consent?, preferred_channel? → ok                                                                                      |
| PATCH /api/invoices/:id/recovery-mode                          | mode (inherit, manual or automatic) → detail                                                                                            |
| POST /api/invoices/:id/retry-ai                                | Run result                                                                                                                              |
| POST /api/invoices/:id/archive                                 | Archive and cancel pending work → ok                                                                                                    |
| POST /api/invoices/:id/pause                                   | Pause invoice → ok                                                                                                                      |
| POST /api/invoices/:id/resume                                  | Resume invoice → ok                                                                                                                     |
| POST /api/invoices/:id/documents                               | Multipart file → document result                                                                                                        |
| GET /api/invoices/:id/documents/:doc                           | File bytes, query preview=1 for inline PDF                                                                                              |
| DELETE /api/invoices/:id/documents/:doc                        | Remove document → ok                                                                                                                    |
| GET /api/invoices/:id/evidence                                 | Evidence PDF                                                                                                                            |

Batch limits are 10 files, 10 MiB each, 50 MiB combined and 500 records. Preview PDF, CSV, XLS or XLSX and review the returned issues before confirming. Deletion can cascade to related data. Use isolated synthetic data for destructive tests.

## Payments, inbox and decisions

[Reconciliation](../backend/razorpay.js) · [Delivery](../backend/mail.js)

| Method and path                                      | Input → result                                                                                                               |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| GET /api/invoices/:id/payments                       | Payment list                                                                                                                 |
| POST /api/invoices/:id/payments                      | amount, paid_on, method, reference?, confirmed=true, request_key (UUID), optional multipart receipt as file → updated record |
| GET /api/invoices/:id/payment-links                  | Link history                                                                                                                 |
| POST /api/invoices/:id/payment-link                  | acceptPartial?, expiryDays?, forceNew?, requestKey? → link or reused/alreadyPaid result                                      |
| POST /api/invoices/:id/payment-link/cancel           | linkId? → cancellation result                                                                                                |
| POST /api/invoices/:id/payment-link/retry-generation | prepareReply? → outcome and dispatch state                                                                                   |
| POST /api/invoices/:id/payment-link/share            | Prepare linked email draft                                                                                                   |
| POST /api/invoices/:id/payments/sync                 | Provider reconciliation result                                                                                               |
| POST /api/invoices/:id/payment-links/retry           | Retry link operations and sync                                                                                               |
| POST /api/tasks/:id/resolve                          | Complete non-routine follow-up review → ok                                                                                   |
| GET /api/inbox                                       | Conversation summaries                                                                                                       |
| GET /api/inbox/:id                                   | Invoice conversation detail                                                                                                  |
| POST /api/inbox/:id/read                             | Mark read → ok                                                                                                               |
| POST /api/inbox/:id/send                             | channel? (gmail or whatsapp), subject (required for Gmail), body, attachOriginal?, includePaymentLink? → submission result   |
| POST /api/inbox/sync                                 | Mailbox sync result                                                                                                          |
| DELETE /api/inbox                                    | Clear workspace conversations → count                                                                                        |
| DELETE /api/inbox/:id                                | Clear invoice conversation → ok                                                                                              |
| DELETE /api/inbox/:id/messages/:emailId              | Remove message → result                                                                                                      |
| POST /api/approvals/:id/reconcile                    | confirmed=true, outcome (Found in Sent or No submission found) → reconciliation                                              |
| POST /api/approvals/:id/approve                      | version → delivery result                                                                                                    |
| PATCH /api/approvals/:id/draft                       | subject, body, version → update result                                                                                       |
| POST /api/approvals/:id/reject                       | version → rejection result                                                                                                   |

Inbox `:id` is an invoice ID. Manual payment methods are Bank transfer, UPI, Cheque, Cash or Other. A payment claim in a message does not replace verification.

## Workforce

[Routes](../backend/workforce/routes.js) · [Worker fields](../backend/workforce/domain.js) · [Service](../backend/workforce/service.js)

A worker record uses name, code, mobile, email, department, designation, joined, salary, pay_day (1–31), language, consent and active. The normalizer supplies defaults. Channels are email, manual, cloud and whatsapp_web. Use fresh UUIDs for new campaign and assistant requests, reusing the same key on retry.

| Method and path                           | Input → result                                                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /api/workforce                        | Workers, payroll, activity, campaigns and settings                                                                                           |
| POST /api/workforce/workers               | Worker → save result                                                                                                                         |
| PATCH /api/workforce/workers/:id          | Worker → save result                                                                                                                         |
| DELETE /api/workforce/workers/:id         | Delete worker → result                                                                                                                       |
| GET /api/workforce/template               | XLSX template                                                                                                                                |
| POST /api/workforce/preview               | Multipart file up to 3 MiB → parsed preview                                                                                                  |
| POST /api/workforce/validate              | rows (1–1000) → validation preview                                                                                                           |
| POST /api/workforce/import                | rows (1–1000) → import result                                                                                                                |
| PATCH /api/workforce/settings             | Nonempty subset of autopilot, paused, welcome, meeting, deadline, salary_notice, owner_notice, timezone, channel → ok                        |
| POST /api/workforce/payroll               | Generate current period → result                                                                                                             |
| POST /api/workforce/payroll/:id/payment   | amount, reference, date, verified=true, notify? → recorded salary payment                                                                    |
| POST /api/workforce/notifications         | key, title, template, body?, channel, ids, attachment_id?, at?, frequency? → campaign or reminder                                            |
| PATCH /api/workforce/reminders/:id        | at, frequency, previous, previousFrequency → updated schedule                                                                                |
| POST /api/workforce/reminders/:id/cancel  | Cancel reminder                                                                                                                              |
| POST /api/workforce/deliveries/:id/cancel | Cancel delivery                                                                                                                              |
| POST /api/workforce/deliveries/:id/manual | Recheck eligibility → manual WhatsApp URL                                                                                                    |
| POST /api/workforce/deliveries/:id/retry  | Retry failed recipient → state                                                                                                               |
| POST /api/workforce/attachments           | Multipart file up to 10 MiB → id, name, mime, size_bytes                                                                                     |
| DELETE /api/workforce/attachments/:id     | Remove unused upload → ok                                                                                                                    |
| GET /api/workforce/whatsapp/status        | Session status                                                                                                                               |
| GET /api/workforce/whatsapp/qr            | Pairing response, keep private                                                                                                               |
| POST /api/workforce/whatsapp/connect      | Empty for Web or phone_id, business_account_id?, token?, version?, template_prefix?, verify_token?, app_secret? for Cloud → connection state |
| POST /api/workforce/whatsapp/reset        | Reset Web session → state                                                                                                                    |
| POST /api/workforce/whatsapp/reconnect    | Reconnect → state                                                                                                                            |
| POST /api/workforce/whatsapp/disconnect   | Empty for Web or clearCredentials for Cloud → state                                                                                          |
| POST /api/workforce/whatsapp/test         | worker_id?, mobile?, template_name?, language_code? → external test submission                                                               |
| POST /api/workforce/assistant             | instruction (3–600 characters), key → assistant result                                                                                       |

Use workspace-local `YYYY-MM-DDTHH:mm` for `at`. Frequencies are once, daily, weekly and monthly.

## Business operations

[Router and worker event handling](../backend/operations.js)

| Method and path                               | Input → result                                                                                                                                     |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /api/operations                           | Operations snapshot with tasks, activity, attendance and financial data                                                                            |
| POST /api/operations/tasks                    | key (UUID), title, description?, ids (1–200 workers), deadline (local minute), priority (Normal, High or Low), remind, attachment_id? → assignment |
| POST /api/operations/tasks/:id/review         | action (Approve, Corrections or Cancel) → review result                                                                                            |
| GET /api/operations/tasks/:id/file/:kind      | submission or assignment attachment → file                                                                                                         |
| POST /api/operations/office                   | office, lat, lng, radius (10–5000 m), accuracy (1–200 m) → ok                                                                                      |
| POST /api/operations/attendance-settings      | enabled, checkin and checkout (HH:mm), retention (7–730 days) → ok                                                                                 |
| POST /api/operations/attendance-runtime/check | Force health refresh → attendanceRuntime                                                                                                           |
| POST /api/operations/exceptions               | id (worker), day, kind, note → exception                                                                                                           |
| GET /api/operations/attendance.csv            | CSV export                                                                                                                                         |
| POST /api/operations/cash                     | kind (snapshot or expense), amount, day, note → cash result                                                                                        |
| POST /api/operations/owner                    | phone (international or empty to revoke) → verification instructions                                                                               |
| POST /api/operations/schedule                 | hour (0–23 or null), channel (email or whatsapp_web), alerts → schedule result                                                                     |
| POST /api/operations/report/generate          | key? (UUID) → report and summary                                                                                                                   |
| POST /api/operations/report                   | key (UUID), channel? → delivery queue summary                                                                                                      |
| GET /api/operations/report.pdf                | Current business PDF                                                                                                                               |
| GET /api/operations/reports/:id/pdf           | Report PDF by notification ID                                                                                                                      |
| POST /api/operations/copilot                  | key (UUID), instruction → summary and status                                                                                                       |

Operations exceptions distinguish Remote work, Approved leave, Location unavailable and Owner correction. Owner phone verification uses the registered WhatsApp sender. Never share the returned challenge or authorize external sends during offline testing.
