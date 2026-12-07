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
- **Owner live checkout steps still remaining:** Approve pending draft `#9` in DuesPilot (sending the Gmail reply with the real Razorpay Test Link), complete Razorpay Test Checkout from the buyer Gmail account, observe automatic 15s polling reconciliation to `INR 15,000.00` partially paid (`is_test = 1`), generate/pay the follow-up `INR 15,000.00` remaining balance link to settle `DP-LIVE-2003` (`0.00 INR` outstanding test balance) and trigger Test Mode payment acknowledgement, and configure live credentials + registered webhooks only when deploying publicly. See [RAZORPAY_SETUP.md](RAZORPAY_SETUP.md).
