# Safe evaluation walkthrough

Use a fresh local QA schema and synthetic addresses. Start with `npm run dev:local`, create a workspace, import `frontend/public/samples/invoices.csv`, review the rows and open an invoice. Use the Recovery page to prepare a draft, then inspect the activity record. In Workforce, import `frontend/public/samples/workers.csv`, assign a task, review a submitted result and inspect attendance settings. Open Copilot with `show pending invoices` or `aaj ki attendance batao` and observe the deterministic result.

Provider demonstrations require separately authorized test credentials. Keep Gmail live sending disabled unless an allowlisted test recipient is configured. Razorpay Test Mode is synthetic and must remain isolated from live invoices. Do not expose the owner’s workspace or WhatsApp profile in a public demonstration.

Expected observable outputs include an empty authenticated workspace, row-level import validation, exact INR balances, a draft or owner-review state, an activity record, worker task state transitions and a restricted attendance gateway that returns 404 for owner APIs. Each evaluator uses a separate local workspace and synthetic data. No shared owner records, credentials, linked WhatsApp session or live provider recipient is part of this flow.
