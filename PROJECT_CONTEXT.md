# DuesPilot AI

The application serves Indian small businesses managing INR receivables. React, Vite, React Router, Lucide and plain CSS provide the interface. Express, mysql2 and MySQL implement session authentication, the invoice ledger, recovery activity and persistent follow-up tasks. Original files and evidence are private database blobs.

## Live workflow

1. The owner uploads PDFs, CSVs, XLSX or XLS files together, reviews each row, confirms the buyer email and opening payment, and imports selected invoices. A new business starts empty.
2. Gemini extracts invoice fields and selects validated recovery tools using recent correspondence, open tasks, policy and balances. Scheduled and manual runs use database locks. Stored agent actions explain decisions.
3. The owner reviews and approves a versioned draft. Gmail SMTP submits to the saved buyer after the server rechecks ownership, contact, eligibility, balance, attachment and transport. Uncertain results require reconciliation.
4. IMAP reads relevant correspondence from the bound mailbox using UID validity, a cursor, sender, invoice reference, reply headers and message-ID deduplication. Matched replies are stored before analysis. Commitments, claims and disputes can create tasks or drafts. Only verified payments reduce outstanding.
5. Invoice details contain evidence, documents, the timeline and payment history. The owner can review disputes, prepare clarification drafts and export the PDF case record.

## Operational boundaries

Workspace 1 owns the configured mailbox and is the authorized workspace (`RAZORPAY_WORKSPACE_ID=1`) for Razorpay Standard Payment Links, HMAC-SHA256 webhook ingestion (`POST /api/webhooks/razorpay`), buyer redirect verification (`GET /api/payment-status`), and automatic MySQL payment/refund/dispute reconciliation (`backend/razorpay.js`). Non-authorized workspaces show `Payment gateway not connected` and cannot create links or receive online payment updates. The configured MySQL service listens on port 3306. Legacy records remain in the base tables. The live invoice view excludes old demo businesses and invoices associated with simulated mail or approvals. Live overview, inbox, agent and scheduler queries use that view. A fresh invoice cannot reuse a quarantined invoice number in the same business.

The scheduler requires a running backend. Each website login has a server-side session. Gmail is a single administrator-bound integration, and Razorpay is similarly bound to Workspace 1 via server environment variables (`backend/.env`). There is no per-user OAuth. Connection checks, SMTP acceptance, recipient-confirmed arrival, Payment Link creation, signed webhook verification, and settled payment reconciliation are tracked separately. See [Razorpay setup guide](RAZORPAY_SETUP.md), [test results](TEST_REPORT.md) and [deployment](DEPLOYMENT.md).
