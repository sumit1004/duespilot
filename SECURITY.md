# Security and privacy

DuesPilot is an owner-authenticated receivables and workforce application. This file records the implemented controls and the risks that still require operational review. It is not a security certification.

## Trust boundaries

The browser, uploaded documents, buyer email and WhatsApp messages, provider callbacks, Gemini output and worker GPS readings are untrusted inputs. The Express server selects the workspace from the authenticated session, validates requests with Zod, uses parameterized MySQL queries, and records provider and agent outcomes.

## Controls

- Passwords use bcrypt. Successful sign-in regenerates the session. Mutations require a session CSRF token and an allowed browser origin. Production requires `COOKIE_SECURE=true`.
- Sensitive queries bind `business_id` from the session. Public attendance is a separate gateway exposing only attendance links, static assets and health checks.
- Money uses integer paise and transactional updates. Razorpay callbacks require signatures and configured merchant, mode, currency, link and payment identity. Test Mode rows stay marked as test data.
- Agent tool arguments are schema-validated and server-authorized. Incoming content cannot select a workspace, issue SQL or run a shell command. Free-form outbound content remains review-bound under policy.
- Uploads have size, count, archive expansion, worksheet and formula-injection safeguards. Downloaded attachments are workspace-scoped and expire or are retained only while referenced.
- Public-resource controls bound AI requests per workspace, provider usage, concurrent AI work, Chromium sessions, upload/document processing and queued jobs. Puppeteer browser installation and archive-processing inputs are owner-controlled; the application does not expose a browser service or proxy configuration to anonymous users.
- WhatsApp Web profiles are workspace-scoped and excluded from Git. Tests use a separate `qa-whatsapp-sessions` directory and never remove real profiles.
- Demo Mode uses a separate hashed-cookie session and `demo_sessions` record, creates a new `businesses.demo=1` workspace per visitor, and never reuses owner credentials or session IDs. Server middleware allowlists only synthetic recovery actions and read-only Copilot commands; provider sends, uploads, settings mutations, payment links, attendance confirmation and browser initialization are denied.

## Dependency status

The December 2026 remediation reports zero vulnerabilities from both full and production-only npm audits. WhatsApp remains on `1.34.8`; compatible overrides update `@puppeteer/browsers`, `chromium-bidi` and `glob`. The vulnerable install/archive paths are not reachable from anonymous application input, but live provider acceptance and a public deployment still require owner-authorized verification.

## Known limitations

Browser GPS is evidence for a location check and cannot prove physical presence or prevent device spoofing. WhatsApp Web is an unofficial browser integration and depends on a linked device and provider availability. Gmail, Gemini and Razorpay availability, quotas and terms remain external dependencies. Backups, production hosting, secret rotation and retention require operator configuration.

## Secret handling

Keep `backend/.env`, WhatsApp sessions, database backups and provider credentials outside Git. `.env.example` contains placeholders only. The December 2026 scan found six generic API-key-shaped strings in test fixtures. They are synthetic values used to test redaction and are not credentials. No key was found in the production bundle. Rotate any real credential if it is ever committed.

## Reporting

Do not include buyer, worker, token, payment or provider credentials in issues. Reproduce against a dedicated schema ending in `_qa` or `_test`, redact logs and report the affected commit and endpoint.
