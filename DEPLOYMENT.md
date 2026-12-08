# DuesPilot deployment

Serve the Vite build and API through one persistent Express process. MySQL holds invoice files, sessions, ledger entries and scheduled work. The process needs outbound Gmail TLS on 465 and 993, Gemini HTTPS on 443, and private MySQL connectivity.

## Local build and production cookie requirements

From PowerShell at the repository root:

```powershell
npm ci
npm run build
$env:NODE_ENV='development'
$env:HOST='127.0.0.1'
$env:PORT='5000'
$env:FRONTEND_URL='http://localhost:5000'
npm start
```

Open http://localhost:5000 for a local development-mode smoke check. Production mode must use an HTTPS reverse proxy, an HTTPS `FRONTEND_URL` and `COOKIE_SECURE=true`; do not run a production session over plain HTTP. Use `/health/live` for process liveness and `/health/ready` for database readiness. Keep the laptop awake, Windows MySQL running and the Node process supervised. Configure a service manager with the repository as the working directory and restart on failure. Shutdown stops job intake, drains in-flight work and closes the pool.

## Database and backups

Use the existing configured database. Before a schema update, take a private Workbench data and structure export with routines, views and binary documents included, or use mysqldump with --single-transaction and --hex-blob. Verify a restore in a separate database. Run npm run db:init against the intended database. The live-only view isolates historical test communications while preserving their records. Keep private backups off the public web root, with restricted access. Use a dedicated least-privilege MySQL application account for a public rollout and keep the database on loopback or a private network. Configure an encrypted backup destination and a retention policy before long-term operation.

## Protected temporary access & public Razorpay webhooks

An authorized Cloudflare account, a hostname in that account and an Access policy are needed. In Cloudflare Zero Trust, create a self-hosted Access application for the hostname and allow only the owner and approved judges. Create a named Tunnel, install its connector on this computer using the dashboard's local command, and route only the hostname's HTTP service to http://127.0.0.1:5000. Keep the connector token private. Set `FRONTEND_URL` and `PUBLIC_BASE_URL` to the exact public HTTPS origin and `COOKIE_SECURE=true` before restarting Node. The server trusts loopback for the TLS-forwarding proxy. Keep application login enabled. [Cloudflare Tunnel documentation](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/)

Note for Razorpay live webhooks and buyer payment callbacks:
- `POST /api/webhooks/razorpay` must be reachable over HTTPS by Razorpay webhook servers without interactive Cloudflare Access prompts (configure an Access bypass policy strictly scoped to `/api/webhooks/razorpay` and optionally buyer-facing `/payment/status` and `/api/payment-status`, relying on HMAC-SHA256 signature verification with `RAZORPAY_WEBHOOK_SECRET` and `RAZORPAY_KEY_SECRET` at the application layer).
- Register `${PUBLIC_BASE_URL}/api/webhooks/razorpay` in Razorpay Dashboard → Webhooks and complete `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `RAZORPAY_EXPECTED_ACCOUNT_ID` in `backend/.env`. See [RAZORPAY_SETUP.md](RAZORPAY_SETUP.md).

From a second device, verify that anonymous users encounter Access, sign in with the authorized account, refresh a protected deep link, and repeat the invoice approval and real buyer reply workflow. Check that private documents require workspace authentication, sync advances with the browser closed, and balances and attachments persist after a controlled restart. For rollback, stop the tunnel connector and restore the local development origin. Do not weaken the production secure-cookie setting.

## Hosting assessment

Render Free blocks outbound SMTP on 465 and 587. Railway restricts SMTP to Pro and above. Vercel Functions have bounded invocation durations. These options do not meet this implementation's combined Gmail and continuous-worker requirements. No cloud host egress was tested. The verified networking path is this machine. [Render](https://render.com/docs/free) · [Railway](https://docs.railway.com/networking/outbound-networking) · [Vercel](https://vercel.com/docs/functions/limitations)

For an always-on server, verify both Gmail logins, Gemini (`Settings → AI Engine → Test AI Connection`), database access, storage restoration and the real mail round trip on that host before switching the hostname. Configure `FRONTEND_URL` and `PUBLIC_BASE_URL` cleanly (both loopback `localhost`/`127.0.0.1` ports are permitted automatically in local non-HTTPS dev). An uncertain send requires checking Gmail Sent before any retry. A missing reply requires checking sender, invoice reference or headers, the last successful sync, and whether the backend is running.
