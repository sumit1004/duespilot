# Testing and evidence

Run unit tests with `npm test`. Run MySQL-backed tests only with an explicit local schema ending in `_qa` or `_test`, then use `npm run db:qa` and `npm run test:integration`. `npm run test:browser` exercises Playwright against the isolated schema. `npm run test:accessibility` runs the browser accessibility path. `npm run build`, `npm run lint` and `npm run format:check` are independent checks.

The default unit harness disables live email, Gemini, Razorpay and WhatsApp credentials through `tests/offline.js`. `tests/qa.js` rejects the configured application schema and non-loopback database hosts. Integration fixtures use synthetic addresses, provider adapters and isolated workspaces. They do not prove delivery, real settlement, GPS presence or live provider availability.

The latest isolated serial run on 9 December 2026 passed 50/50 integration subtests across the agent security, autopilot, core workspace, operations, Razorpay, mail, upload, WhatsApp recovery and workforce suites. Unit tests passed 36/36. The first parallel integration run had two suite-level failures from shared mutable provider state, so the release command runs serially.

The current unit run passed 41/41. The earlier unit-only coverage run passed 36/36 and measured 24.62% lines, 62.45% branches and 38.65% functions across `backend/**/*.js`. This is a baseline, not a release threshold. `npm run test:coverage` also includes the database suites when run with the isolated QA schema. Generated coverage, Playwright reports and recordings are ignored by Git.

`npm run benchmark` measures exact money and date helpers plus 100 loopback `/health/live` requests through the Express application and prints median and p95 milliseconds. It does not contact MySQL or external providers. `npm run lint:all` is the application-wide scan, while `npm run lint` is the fast maintained-harness gate.
