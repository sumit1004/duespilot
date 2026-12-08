# Testing and evidence

Run unit tests with `npm test`. Run MySQL-backed tests only with an explicit local schema ending in `_qa` or `_test`, then use `npm run db:qa` and `npm run test:integration`. `npm run test:browser` exercises Playwright against the isolated schema. `npm run test:accessibility` runs the browser accessibility path. `npm run build`, `npm run lint` and `npm run format:check` are independent checks.

The default unit harness disables live email, Gemini, Razorpay and WhatsApp credentials through `tests/offline.js`. `tests/qa.js` rejects the configured application schema and non-loopback database hosts. Integration fixtures use synthetic addresses, provider adapters and isolated workspaces. They do not prove delivery, real settlement, GPS presence or live provider availability.

The baseline on 9 December 2026 had 36 unit tests passing. The first parallel integration run had two suite-level failures from shared mutable provider state. A serial rerun passed the affected autopilot and workforce suites. The complete post-change suite and browser checks remain dependent on the local QA database and are recorded only after execution.

The unit-only coverage run on this commit passed 36/36 and measured 24.62% lines, 62.45% branches and 38.65% functions across `backend/**/*.js`. This is a baseline, not a release threshold. `npm run test:coverage` also includes the database suites when run with the isolated QA schema. Generated coverage, Playwright reports and recordings are ignored by Git.

`npm run benchmark` measures 1000 synthetic batches of exact money and date helpers and prints median and p95 milliseconds. It does not contact MySQL or external providers. `npm run lint:all` is an exploratory legacy-code scan. The release `npm run lint` command checks the maintained test harness and security checks while the existing application-wide baseline is reduced incrementally.
