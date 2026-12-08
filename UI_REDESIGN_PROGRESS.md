# DuesPilot interface redesign

## Baseline and feature inventory

The previous sidebar repeated local navigation. Settings showed multiple categories at once. Workforce repeated the directory header, Copilot contained reporting tabs, and notifications and activity grew vertically with every record.

- Workspace.jsx owns overview metrics, operational run and pause, commitments, approval decisions and invoice search, creation and deletion. It uses dashboard/summary, agent, approvals and invoices. Entry.jsx retains original upload, preview, correction, payment and creation requests.
- Detail.jsx owns inbox selection, read, send, channel filters, deletion, reviews, replies, attachments, invoice details, edits, payments, recovery, evidence and payment links. Existing inbox, invoices, approvals, documents, payment and reconciliation endpoints remain authoritative.
- Workforce.jsx owns worker CRUD, template, import, preview, validation, salary records, receipts, notification composition, attachments, scheduled jobs, recipient evidence, cancel and retry under /api/workforce. Scheduled jobs belong with notifications. Rules belong in Settings.
- Operations.jsx owns assignments, files, review, attendance, CSV, exceptions, Copilot, cash, PDF, generation, deliveries, impact and activity under /api/operations. AttendanceLink uses the public token endpoints.
- Settings.jsx owns workspace preferences, recovery, payment provider, Gemini, Gmail diagnostics, WhatsApp session, workforce policy, office, owner verification, report schedule, password and logout. It uses settings, workforce, operations and auth endpoints. PaymentStatus.jsx retains the public callback.
- main.jsx and common.jsx supply authentication, routing, CSRF, dialogs, loading and notifications. No server migration is planned.

The original build passed. Unit tests passed 31/31 and integration tests passed 43/43 against duespilot_ui_qa. Browser baseline captures cover 14 destinations.


## Redesign implementation & final verification

- **Navigation & shell (`frontend/src/Workspace.jsx`, `main.jsx`, `design.css`):** Replaced the 5-group multi-row sidebar with a clean 6-item primary rail (`Overview`, `Receivables`, `Workforce`, `AI Copilot`, `Business Insights`, `Settings`), persistent top breadcrumb + `Ask Copilot` bar, grouped in-page section tabs (`Invoices | Inbox | Recovery`, `Workers | Tasks | Attendance | Payroll | Notifications`, `Cash Flow | Reports | Impact | Activity`, `General | Integrations | Automation | Attendance | Owner Access | Reports | Account`), and a mobile `<dialog>` navigation drawer.
- **Page & layout polish (`Detail.jsx`, `common.jsx`, `Settings.jsx`, `Workforce.jsx`, `Operations.jsx`, `design.css`):** Preserved all routes, forms, and API workflows across `Overview` (unified KPI strip, receivables breakdown, `Needs attention`, `Automation`, `Quick actions`, `Upcoming commitments`, `Recent agent activity`), `Receivables`, `Workforce` (with `PATCH /api/workforce/reminders/:id` optimistic concurrency editing in `backend/workforce/routes.js`), `AI Copilot`, `Business Insights`, and tabbed `Settings` (`backend/auth.js` exposing `timezone` on `/api/auth/me`). Fixed `.toolbar > .field` flex-basis height expansion on Attendance `Day`/`Month` date filters and `.dp-settings .formgrid > .btn` stretch on the Attendance `Use my current location` button.
- **Final post-edit verification (`duespilot_ui_qa`, `duespilot_test`, live checks):**
  - `npm test`: **31 of 31** unit tests passed (`0` failures).
  - `npm run build`: Vite production bundle compiled cleanly in `892ms` (`frontend/dist/assets/index-D6g4GJFF.js`, `index-Bv2_gQsT.css`).
  - `npm run db:init` (`duespilot_test`): `MySQL connected successfully`, `DuesPilot schema ready`.
  - `npm run test:integration` (`duespilot_ui_qa`): **43 of 43** integration tests passed across all 8 suites (`0` failures).
  - `npm run test:browser` (`duespilot_ui_qa`): `Browser PASS` (`0` console/page errors).
  - `node tests/ui-redesign.js after` (`duespilot_ui_qa`): Passed all 21 routes (`overview`, `invoices`, `inbox`, `recovery`, `workforce/{workers,tasks,attendance,payroll,notifications}`, `copilot`, `cash-flow`, `reports`, `activity`, `impact`, `settings{,/integrations,/automation,/attendance,/owner,/reports,/account}`), 6 `.dp-nav` links, active link count `=== 1`, browser back/forward/reload, and zero horizontal overflow across `1440`, `1280`, `1024`, `768`, and `390`px viewports.
  - `npm run test:mail`: Verified `SMTP Connected` and `IMAP Connected`.
  - Isolated QA fixture workspace verified intact. Private invoice, worker and WhatsApp identifiers are redacted.
