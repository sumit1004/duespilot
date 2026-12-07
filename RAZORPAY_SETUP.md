# DuesPilot AI — Razorpay Setup & Production Guide

DuesPilot AI uses **Razorpay Standard Payment Links**, server-verified **HMAC-SHA256 Webhooks**, and authoritative **Razorpay REST API verification** (`razorpay` Node SDK `^2.9.8`) to collect online payments (UPI, cards, netbanking, wallets) and reconcile MySQL ledger balances automatically.

## 1. Security & Merchant Workspace Binding

- API and webhook secrets live **exclusively on the backend server** in `backend/.env`. Never expose `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET` in frontend code, Git commits, logs, or AI prompts.
- Razorpay integration is bound to a single authorized workspace via `RAZORPAY_WORKSPACE_ID` (default `1`, **tarq digital**). Other workspaces cannot generate links, trigger gateway syncs, or view merchant credentials (`Payment gateway not connected`).
- If configured, `RAZORPAY_EXPECTED_ACCOUNT_ID` ensures incoming webhooks must also match your Razorpay merchant `account_id` (`acc_...`).
- **Test Mode on localhost (default development setup):** Set `RAZORPAY_MODE=test`, `RAZORPAY_WEBHOOK_ENABLED=false`, `RAZORPAY_POLLING_ENABLED=true`, `RAZORPAY_RECONCILIATION_INTERVAL_SECONDS=15`, and `PUBLIC_BASE_URL=http://localhost:5000`. Webhooks are **not** required for localhost Test Mode — DuesPilot automatically reconciles captured payments by polling Razorpay REST APIs (`GET /v1/payment_links/:id` and `GET /v1/payments/:id`).
- **Test vs Live isolation:** Invoices flagged `is_test = 1` (including `DP-LIVE-2001` through `DP-LIVE-2004`) are eligible only for Razorpay Test Mode and never count toward live business revenue (`net_recovered`), nor can they collect live funds (`RAZORPAY_MODE=live`). Production invoices (`is_test = 0`) are rejected if accessed in Test Mode.
- `RAZORPAY_MODE` (`live` or `test`) must match the `RAZORPAY_KEY_ID` prefix (`rzp_live_` or `rzp_test_`). DuesPilot rejects mismatched mode/key configurations before making payment calls.

## 2. Environment Variables (`backend/.env`)

Append the following keys to your existing `backend/.env` file (**preserve all existing MySQL, Gmail, Session, and Gemini keys**):

```env
# Razorpay Payment Links, Localhost Polling & Future Webhooks
RAZORPAY_ENABLED=true
RAZORPAY_MODE=test
RAZORPAY_WORKSPACE_ID=1
RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxxxx
RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx
RAZORPAY_WEBHOOK_ENABLED=false
RAZORPAY_WEBHOOK_SECRET=
RAZORPAY_EXPECTED_ACCOUNT_ID=
RAZORPAY_POLLING_ENABLED=true
RAZORPAY_RECONCILIATION_INTERVAL_SECONDS=15
RAZORPAY_LINK_EXPIRY_DAYS=7
RAZORPAY_ALLOW_PARTIAL_PAYMENTS=true
PUBLIC_BASE_URL=http://localhost:5000
```

### Variable Reference

| Variable | Description |
|---|---|
| `RAZORPAY_ENABLED` | Set to `true` to enable Razorpay payment link creation and reconciliation; `false` keeps online collection disabled. |
| `RAZORPAY_MODE` | `test` for Razorpay Test Mode (`rzp_test_...`) or `live` for production (`rzp_live_...`). |
| `RAZORPAY_WORKSPACE_ID` | Authorized workspace ID (`1` for **tarq digital**). |
| `RAZORPAY_KEY_ID` | Razorpay Key ID from Dashboard → Account & Settings → API Keys. |
| `RAZORPAY_KEY_SECRET` | Razorpay Key Secret (server-only). Used for API auth and `callback_url` HMAC-SHA256 verification. |
| `RAZORPAY_WEBHOOK_ENABLED` | Set `false` for localhost polling-only Test Mode; set `true` once publicly hosted with a registered webhook secret. |
| `RAZORPAY_WEBHOOK_SECRET` | Optional when `RAZORPAY_WEBHOOK_ENABLED=false`; required when webhooks are enabled. |
| `RAZORPAY_EXPECTED_ACCOUNT_ID` | Optional Razorpay `acc_...` ID (leave blank in local Test Mode unless restricting webhooks to a specific account). |
| `RAZORPAY_POLLING_ENABLED` | `true` to enable background Razorpay API polling (`GET /v1/payment_links/:id`, `GET /v1/payments/:id`). |
| `RAZORPAY_RECONCILIATION_INTERVAL_SECONDS` | Background polling/retry interval in seconds (`10`–`3600`, default `15` in Test Mode). |
| `PUBLIC_BASE_URL` | `http://localhost:5000` for localhost dev callbacks, or your public HTTPS origin in production (`https://...`). |

## 3. Razorpay Dashboard Configuration Steps

1. **KYC & Live Mode Activation:** Complete Razorpay merchant KYC and activate Live Mode in your Razorpay Dashboard.
2. **Generate API Keys:** Go to **Account & Settings → API Keys**, generate keys, and copy `Key ID` and `Key Secret` into `backend/.env`.
3. **Configure Webhook Endpoint:**
   - Go to **Account & Settings → Webhooks → + Add New Webhook**.
   - **Webhook URL:** `<PUBLIC_BASE_URL>/api/webhooks/razorpay`
   - **Secret:** Choose a strong random secret and place the exact same string in `RAZORPAY_WEBHOOK_SECRET` in `backend/.env`.
   - **Active Events (subscribe to all):**
     - `payment_link.paid`
     - `payment_link.partially_paid`
     - `payment_link.cancelled`
     - `payment_link.expired`
     - `payment.captured`
     - `payment.failed`
     - `refund.created`
     - `refund.processed`
     - `payment.dispute.created`
     - `payment.dispute.won`
     - `payment.dispute.lost`
     - `payment.dispute.closed`
4. **Verify Connection in DuesPilot:**
   - Restart the backend server after updating `backend/.env`.
   - Open **Workspace Settings → Online payment collection (Razorpay)** in DuesPilot AI.
   - Click **Test Connection** to confirm non-mutating API connectivity (`Credentials verified — webhook pending`).
   - Once Razorpay delivers the first signed webhook (or real payment event), status upgrades to `Live & verified`.

## 4. Operational Lifecycle & Guarantees

- **Idempotency & Anti-Double-Counting:** Every Razorpay payment is stored uniquely by `(provider_account_id, provider_mode, provider_payment_id)` alongside webhook delivery SHA-256 and `X-Razorpay-Event-Id` deduplication. Individual captured payments (`pay_...`) are verified directly via Razorpay REST API — cumulative `amount_paid` is never double-credited.
- **Partial Payments & Stale Link Prevention:** Partial payments recalculate remaining invoice balance, keep follow-up schedules updated, and reuse unexpired matching links when valid. If manual payments change or settle the balance, unused `created` links are automatically cancelled.
- **Refunds & Disputes:** Processed refunds (`refund.processed`) and lost chargebacks adjust outstanding balance back up via `payment_reconciliations` while preserving original payment records for audit trail and Evidence PDF export.
- **Owner-Approved Email & Acknowledgements:** Outgoing payment reminders (with Razorpay link and Pay Now HTML button) and post-settlement payment acknowledgements are prepared as owner-approval drafts in Gmail mode — DuesPilot never sends external customer email without approval.

## 5. Testing Safely Without Polluting Live Financial Data

Never run automated tests against your live `duespilot` database. Run unit, integration, and browser suites against an isolated `_test` database:

```powershell
npm test
$env:DB_NAME='duespilot_test'; npm run db:init
$env:DB_NAME='duespilot_test'; npm run test:integration
$env:DB_NAME='duespilot_test'; npm run test:browser
```
