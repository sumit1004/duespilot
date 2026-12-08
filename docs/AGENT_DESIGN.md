# Agent design

The agent observes overdue invoices, buyer mail and WhatsApp events, constructs context from the authenticated business and invoice, chooses a deterministic path when the instruction is explicit, and asks Gemini to interpret ambiguous content. Supported tools are registered in `backend/agent.js` and `backend/operations.js` with Zod validation and business ownership checks.

The strongest autonomous loop is receivables recovery. An invoice becomes overdue, policy checks consent, pause state and eligibility, a reminder draft is created, the owner or configured policy approves delivery, a buyer reply is deduplicated and classified, and a verified payment or commitment changes the next action. Claims, disputes, ambiguous identity and provider uncertainty escalate for owner review.

Gemini receives bounded context and a strict structured response schema. It cannot execute SQL, shell commands or arbitrary network requests. Deterministic balance, invoice resend, payment-link and acknowledgement paths avoid a model call. Agent runs, concise tool arguments and outcomes are persisted in `agent_runs` and `agent_actions`. Sensitive reasoning and credentials are not logged.

The agent adapts through persisted invoice state, follow-up tasks, commitments, disputes, provider reconciliation, retry queues and circuit-breaker fields. Test fixtures cover prompt-injection attempts, cross-workspace selectors, unknown tools, duplicate events and payment safeguards.
