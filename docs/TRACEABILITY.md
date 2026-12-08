# Requirements traceability

| ID          | Implementation                                                  | Evidence                                                                | Scoring area             |
| ----------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------ |
| FR-001      | `backend/auth.js`, `backend/workspace.js`                       | `tests/integration.js` auth lifecycle                                   | Code quality, security   |
| FR-003      | `backend/ingest.js`, `backend/routes.js`                        | `tests/ingest.test.js`, `tests/upload.integration.js`                   | Testing, reliability     |
| FR-007/008  | `backend/domain.js`, `backend/ledger.js`, `backend/razorpay.js` | `tests/domain.test.js`, `tests/razorpay*.js`                            | Security, data integrity |
| FR-011      | `backend/operations.js`, `backend/attendanceGateway.js`         | `tests/operations.integration.js`                                       | Security, accessibility  |
| FR-014      | `backend/agent.js`, `backend/operations.js`                     | `tests/agent-security.integration.js`, `tests/autopilot.integration.js` | Autonomous systems       |
| FR-016      | `scripts/dev.js`, `backend/attendanceRuntime.js`                | `tests/locks-and-startup.test.js`                                       | Reliability              |
| SEC-001/002 | `backend/auth.js`, `backend/policy.js`, `backend/agent.js`      | integration isolation and agent security tests                          | Security                 |
| NFR-003     | `frontend/src`, `tests/accessibility.js`                        | Playwright and axe path                                                 | Accessibility            |
| NFR-006     | `DEPLOYMENT.md`, `.gitignore`, package scripts                  | repository and deployment review                                        | Submission readiness     |

The challenge mapping is concrete. Observation is event ingestion and scheduler work. Decision-making is deterministic classification plus bounded Gemini interpretation. Tool interaction is validated calls in `executeTool` and operations actions. Adaptation is persisted commitments, disputes, retries, payment reconciliation and follow-up state. Every claim still requires the fresh command output listed in `docs/TESTING.md`.
