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
