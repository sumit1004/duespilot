# Autonomous business operations implementation

All frontend navigation, unified Overview dashboard, centralized Settings (including WhatsApp QR connection relocation), backend route/query fixes, database migrations, automated tests, production build, and live server verification have been completed against the existing DuesPilot AI project.

## Root Cause Diagnosed & Resolved

1. **Missing categorized sidebar & direct URL routes (`Workspace.jsx`, `main.jsx`):** The previous revision only showed flat links (`Overview`, `Invoices`, `Inbox`, `Workforce`, `Business`), keeping `AI Copilot`, `Tasks`, `Attendance`, `Cash Flow`, `Reports`, `Agent Activity`, `Recovery`, and `Settings` buried inside sub-tabs or a profile menu. Replaced with a categorized collapsible sidebar (`WORKSPACE`, `RECEIVABLES`, `WORKFORCE`, `BUSINESS`, `SYSTEM`) and direct routes (`/app/overview`, `/app/copilot`, `/app/invoices`, `/app/inbox`, `/app/recovery`, `/app/workforce/{workers,tasks,attendance,payroll,notifications,automation}`, `/app/cash-flow`, `/app/reports`, `/app/activity`, `/app/settings`).
2. **Stale external Vite/backend processes & missing QA schema:** An external `npm run dev` process (`vite` + `backend/server.js`) held port `5173`/`5000` with stale code (`vite:command-lock`), and `duespilot_test` had not been migrated after `ops_*` tables were added to `backend/workforce/schema.sql`. Cleared the stale dev process, verified all 9 `ops_*` tables in both `duespilot` and `duespilot_test`, and restarted the clean server.
3. **Overview, Settings & `locate()` SQL bug (`Workspace.jsx`, `Workforce.jsx`, `Settings.jsx`, `Operations.jsx`, `backend/operations.js`):**
   - Converted `Overview` into a unified business overview across Receivables, Workforce & Payroll, Tasks & Attendance, Cash Flow & Impact, Quick Actions, compact inline AI Copilot (`POST /api/operations/copilot`), Workforce Autopilot status, unified Needs Attention, and Recent Agent Activity.
   - Relocated `WhatsApp Connection` (`Connect WhatsApp` / QR / status / Disconnect confirmation modal) exclusively to `Settings → WhatsApp Connection`, replacing Workforce's inline QR block with a status indicator + link to Settings.
   - Completed Centralized Settings with General, WhatsApp, Gmail, Gemini AI, Razorpay, Recovery Automation, Workforce Automation, Attendance Configuration, Owner WhatsApp Commands, Daily Business Reports, and Password/Account controls.
   - Fixed a live SQL bug in `backend/operations.js` (`locate()` and `attendanceContext()`) where unqualified `expires` / `challenge` across joined `ops_attendance` and `ops_config` threw `ER_NON_UNIQ_ERROR` (HTTP 500) on GPS checks, plus `CONCAT(' · ', e.address)` in `unifiedActivityList`, Hinglish Copilot deterministic handlers, `POST /api/operations/report/generate`, `GET /api/operations/reports/:id/pdf`, `ATTENDANCE_PUBLIC_ORIGIN` UI warning, and lightweight MSMED Act awareness in `Detail.jsx`.

## Operational limits

WhatsApp delivery and incoming attachments depend on the existing linked-device `whatsapp-web.js` session (`LocalAuth`). Ambiguous or interrupted submissions require owner review. Attendance tokens expire after ten minutes, require a public HTTPS `ATTENDANCE_PUBLIC_ORIGIN`, provide location-assisted confirmation rather than biometric/anti-spoof guarantees, never continuously track workers, and never auto-deduct salary. Estimated Time Saved is calculated explicitly from recorded automated reminder counts multiplied by an adjustable minutes-per-reminder factor.


## WhatsApp incoming lock, startup sequencing & mobile attendance completion

- Implemented deterministic bounded advisory locking (`boundedLockKey`, `getWhatsAppLockName`, explicit `RELEASE_LOCK` in `finally` on dedicated MySQL connection in `backend/db.js`), fixed the >64-char lock error in `backend/whatsappRecovery.js` & `backend/operations.js`, added `resolveIncomingSenderPhone()` for safe `@lid` resolution (`getContactLidAndPhone`) and diagnostics (`Settings.jsx` + `whatsappWeb.js`), sequenced `scripts/dev.js` behind `/health/ready`, implemented restricted localhost attendance gateway `backend/attendanceGateway.js` (`npm run attendance:gateway`), and upgraded mobile attendance UX & deterministic command coverage (`Operations.jsx`, `main.jsx`, `operations.js`).
- Verified the historical unit, integration, browser, build and gateway checks. Any linked WhatsApp identity and phone details are redacted. External tunnel exposure and physical second-device testing await owner authorization.

## Unified single-command development startup (`npm run dev`)

- Implemented dependency-ordered startup in `scripts/dev.js` (`npm run dev` / `npm run dev:local` / `npm run dev:attendance`): duplicate-instance guard -> MySQL schema init -> `127.0.0.1:5080` restricted attendance gateway -> `cloudflared` detection (`PATH`, `CLOUDFLARED_PATH`, Windows Registry/Program Files) & Quick Tunnel -> HTTPS `/health/attendance` verification -> runtime `ATTENDANCE_PUBLIC_ORIGIN` injection into Backend (`127.0.0.1:5000`, never editing `backend/.env`) -> Vite (`127.0.0.1:5173`), with non-fatal Cloudflare fallback, IPC status sync (`backend/server.js`, `backend/attendanceRuntime.js`), bounded tunnel recovery, `origin` tracking & stale-token `410` rejection (`backend/operations.js`, `backend/workforce/schema.sql`, `backend/scripts/init.js`), and **Settings → Attendance** runtime diagnostics (`frontend/src/Settings.jsx`, `Operations.jsx`).
- Verified the historical unit, integration, build, browser, route restriction, tunnel fallback and clean shutdown checks. Temporary public tunnel URLs are intentionally redacted.
# Engineering audit continuation

Added isolated offline and QA test bootstraps, a test-only WhatsApp session root, password byte-length validation, production secure-cookie enforcement, attachment reference protection, Razorpay provider identity binding, AI-agent adversarial integration tests, axe-based browser checks, a reproducible helper benchmark, CI checks and engineering documentation. Existing business data and provider session files were preserved.
