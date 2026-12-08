# MySQL data model

Use the actual DDL for column definitions, nullability and indexes. [Core schema](../backend/schema.sql) holds receivables and sessions. [Workforce schema](../backend/workforce/schema.sql) adds workers and operations. Both use one database. [db.js](../backend/db.js) configures a 16-connection pool, UTF-8, UTC sessions and string dates. Receivables use the Kolkata calendar. Workforce schedules use the workspace time zone.

## Relationship map

Arrows below show business relationships. Some are enforced by services instead of foreign keys.

```mermaid
flowchart LR
  users --> businesses
  businesses --> buyers --> invoices
  invoices --> documents
  invoices --> emails --> agent_runs --> agent_actions
  invoices --> approvals
  invoices --> followup_tasks
  invoices --> payment_links --> payment_reconciliations
  invoices --> payments --> invoice_balances
  payment_reconciliations --> invoice_balances
  businesses --> workforce_workers
  workforce_workers --> ops_tasks
  workforce_workers --> ops_attendance
  workforce_workers --> workforce_payroll --> workforce_salary_payments
  workforce_notifications --> workforce_notification_recipients
  workforce_workers --> workforce_notification_recipients
```

## Table inventory

| Tables                                                     | Purpose and constraints                                                                                                                                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| users, businesses                                          | Unique email, one business per user via unique user_id, unique nullable mailbox. Demo accounts are excluded from normal sign-in.                                                                                                |
| sessions                                                   | Binary-collated session key, JSON-encoded session data and indexed expiry in Unix seconds. The request guard verifies the user/business pair separately.                                                                        |
| business_settings, payment_settings                        | One record per business. Recovery settings, model health, payment defaults and poll status.                                                                                                                                     |
| buyers, invoices                                           | Buyer identity and consent, invoice amount, dates, opening credit and environment. Composite buyer/business foreign key. Invoice number unique per business. The business, archived, due index supports scoped due-date access. |
| documents, email_documents                                 | Invoice originals and evidence bytes, plus message/document join pairs. Documents may be staged before invoice association.                                                                                                     |
| upload_batches, upload_batch_files                         | UUIDs, preview payload, import state, staged bytes and errors. Lookup by business/expiry or batch/business. Deleting a batch cascades to its staged files.                                                                      |
| payments                                                   | Positive payment amounts. Unique business/request key, invoice/reference and provider account/mode/payment ID. Nullable identity columns require service checks too.                                                            |
| payment_link_operations, payment_links                     | The operation stores creation intent by business/request key. Links store provider identity, reference, amount, expiry and status. Unique provider account/mode/link ID. Both tables index business, invoice and status.        |
| payment_webhook_events                                     | Signed event payload, hash, processing state and retry time. Provider/delivery hash and provider/account/event ID deduplicate deliveries. Business can be unresolved at intake.                                                 |
| payment_reconciliations                                    | Provider evidence, adjustment, review and acknowledgement state. Unique provider/account/mode/event kind/external reference. Indexes support invoice status and pending AI work.                                                |
| emails, email_sync_state, mail_diagnostics                 | Gmail and WhatsApp messages, mailbox checkpoint and diagnostic requests. Business/message ID and business/diagnostic request key prevent reprocessing.                                                                          |
| approvals, email_reconciliations                           | Versioned drafts, recipient, snapshot balance, provider state and policy result. One uncertain-submission resolution per approval. Business/state index supports owner review.                                                  |
| payment_commitments, followup_tasks                        | A promise is unique per invoice/date/amount. A follow-up key is unique per invoice. The state/due index supports pending work.                                                                                                  |
| agent_runs, agent_actions                                  | A unique non-null email ID prevents duplicate runs for one inbound message. Actions store tool, summary, arguments and result.                                                                                                  |
| ai_requests, ai_jobs, ai_cache                             | Usage and errors, retry status and cached JSON responses. Jobs and cache entries have separate business-scoped unique keys. Due jobs use business/status/next_retry_at.                                                         |
| workforce_settings, workforce_workers                      | Workspace policy, channel settings and workers. Code, email and mobile each have business-scoped uniqueness. Missing contacts can be null.                                                                                      |
| workforce_payroll, workforce_salary_payments               | Unsigned integer paise. Unique business/worker/period, paid ≤ amount and unique business/payment reference. Composite foreign keys bind the worker and payroll to the business.                                                 |
| workforce_attachments                                      | File metadata, SHA-256, binary contents and optional expiry. Notification and task attachment references need application-level ownership checks.                                                                               |
| workforce_notifications, workforce_notification_recipients | Unique business/request key and notification/worker pair. State/next_at supports the delivery queue.                                                                                                                            |
| workforce_reminders, workforce_activity                    | Scheduled recurrence keyed by business/request and a separate activity feed ordered by business and ID.                                                                                                                         |
| ops_config, ops_attendance_settings                        | Office coordinates, radius, accuracy, owner challenge, report schedule and separate attendance policy, times and retention.                                                                                                     |
| ops_tasks, ops_events                                      | A task is unique per business/request/worker. A business/event key prevents duplicate operations and supports replaying Copilot results.                                                                                        |
| ops_attendance, ops_exceptions                             | Unique request token hash, action, expiry, distance, accuracy, challenge and confirmation. Owner exceptions are separately recorded with worker, date, kind and note.                                                           |
| ops_cash                                                   | Decimal cash snapshots and expenses by business and day. Independent from invoice settlements.                                                                                                                                  |
| ops_inbox, ops_recovery_requests                           | Incoming operations messages keyed by business/provider ID and queued recovery runs keyed by business/request.                                                                                                                  |

## Balance semantics

[Domain helpers](../backend/domain.js) parse INR decimal strings into BigInt paise. Invoice and cash columns use `DECIMAL(14,2)`. The `invoice_balances` view aggregates payments and adjustments separately before joining them. For a live invoice, outstanding equals the greater of zero and total minus opening paid minus eligible payments plus reconciled refund and lost-chargeback adjustments. Test invoices also account for test payments and reversals. Opening paid reduces the debt and is separate from newly recovered cash.

`live_invoice_balances` excludes demo businesses and invoices associated with simulated messages or approvals. **It does not filter out every test invoice.** Code computing live totals must also apply the environment rules. The views aggregate payment rows, so only verified funds belong in `payments`. Failed attempts, disputes and claims belong in review or reconciliation records.

## Writes, retries and recovery

- [Transaction helper](../backend/db.js) commits a successful callback or rolls back on error, then releases the connection. Pass the transaction connection through every participating query. Named advisory locks use a separate connection and nonblocking acquisition.
- [Invoice ledger](../backend/ledger.js) locks a business-scoped invoice before recording a payment and updating follow-ups. [Razorpay](../backend/razorpay.js) validates provider identity and applies captures transactionally. The external provider is outside MySQL. A timeout may require reconciliation before retry.
- [Import confirmation](../backend/routes.js) locks the unexpired batch and records imported IDs and confirmation keys with the new invoices. [Payroll](../backend/workforce/service.js) locks the salary row for receipt updates. [Operations](../backend/operations.js) locks attendance requests before challenge issuance and confirmation.
- Deletion can cascade from users, businesses, invoices or workers into payment or communication records. Prefer archiving invoices and deactivating workers when history must survive. These foreign keys do not implement an immutable audit log.

## Initialization and retention

Verify the host and schema first. Use a fresh isolated schema for QA. `npm run db:init` invokes [init.js](../backend/scripts/init.js), checks or creates the database if permitted, creates tables, inspects information_schema, applies conditional ALTERs and backfills, then replaces views. The workforce-only initializer assumes the core tables exist. This is an incremental initializer without a versioned rollback chain. DDL can commit separately. Before upgrading real data, rehearse on a protected copy, take and test a backup, and review environment backfills and uniqueness conflicts.

Sessions expire after seven days and the server removes expired rows on startup. Batch previews expire after two hours from creation or extension. [Jobs](../backend/jobs.js) clean expired batches. AI cache reads require unexpired entries with a six-hour write lifetime. Expiry alone does not prove physical deletion. [Attachment cleanup](../backend/workforce/attachments.js) considers temporary uploads after two hours and qualifying linked files after seven days, subject to references and pending delivery state.

Attendance links expire after ten minutes. Maintenance deletes attendance requests after expiry plus the configured retention (7–730 days, default 90). The request row stores distance and accuracy, not the worker’s precise browser coordinates. Office coordinates, messages, exceptions, documents and provider payloads are separate sensitive records. No global purge deadline is guaranteed for these or for backups. Restrict database access, encrypt backups and set explicit retention and restore procedures before deployment.
