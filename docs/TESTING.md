# Testing and evidence

Run unit tests with `npm test`. Run MySQL-backed tests only with an explicit local schema ending in `_qa` or `_test`, then use `npm run db:qa` and `npm run test:integration`. `npm run test:browser` exercises Playwright against the isolated schema. `npm run test:accessibility` runs the browser accessibility path. `npm run build`, `npm run lint` and `npm run format:check` are independent checks.

The default unit harness disables live email, Gemini, Razorpay and WhatsApp credentials through `tests/offline.js`. `tests/qa.js` rejects the configured application schema and non-loopback database hosts. Integration fixtures use synthetic addresses, provider adapters and isolated workspaces. They do not prove delivery, real settlement, GPS presence or live provider availability.

The latest isolated serial report on 9 December 2026 passed 50/50 integration subtests across the agent security, autopilot, core workspace, operations, Razorpay, mail, upload, WhatsApp recovery and workforce suites. The current unit run passed 41/41. The first parallel integration run had two suite-level failures from shared mutable provider state, so the release command runs serially.

The latest reported combined run passed 91/91 tests and measured 78.59% lines, 69.99% branches and 78.30% functions across `backend/**/*.js`. This is an evidence report, not an arbitrary release threshold. A fresh `duespilot_final_qa` initialization and database-backed rerun in the current environment timed out at `127.0.0.1:3306`, so those commands remain a release blocker here until MySQL is available. Generated coverage, Playwright reports and recordings are ignored by Git.

The final dependency check reports zero vulnerabilities from both `npm audit` and `npm audit --omit=dev`. WhatsApp remains at `1.34.8`; compatibility was checked for `Client`, Puppeteer launch, browser path helpers, CJS `archiver`, `glob.sync` and `archiver-utils` expansion. The browser and accessibility reports above are fixture evidence, not live Gmail, WhatsApp, Razorpay or public deployment acceptance.

For the interactive evaluator path, use [docs/DEMO.md](DEMO.md). Demo sessions are created only through the server-side `/api/demo/enter` route, receive a fresh `businesses.demo=1` workspace, and are limited to read-only navigation plus explicitly simulated recovery actions. Demo verification must use the isolated QA schema; it must never target the owner’s schema or provider credentials.

`npm run benchmark` measures exact money and date helpers plus 100 loopback `/health/live` requests through the Express application and prints median and p95 milliseconds. It does not contact MySQL or external providers. `npm run lint:all` is the application-wide scan, while `npm run lint` is the fast maintained-harness gate.
