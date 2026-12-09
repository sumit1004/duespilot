import { env, requireThat } from './db.js'
export function emailConnectionState(s = {}) {
  if (s.demo) return { status: 'disabled', label: 'Disabled in Demo Mode', message: 'External email is disabled in Demo Mode.' }
  if (env.LIVE_EMAIL_ENABLED !== 'true') {
    return { status: 'live_disabled', label: 'Live email disabled', message: 'Live email is disabled. Set LIVE_EMAIL_ENABLED=true for the authorized owner workspace.' }
  }
  if (!env.EMAIL_USER || !env.EMAIL_APP_PASSWORD) {
    return { status: 'credentials_missing', label: 'Credentials missing', message: 'Gmail credentials are not configured on the server.' }
  }
  const configuredMailbox = env.EMAIL_USER.toLowerCase().trim()
  const workspaceMailbox = String(s.mailbox || '').toLowerCase().trim()
  if (!workspaceMailbox) {
    return { status: 'mailbox_unbound', label: 'Workspace mailbox not bound', message: 'Bind the authorized Gmail mailbox to this workspace before sending.' }
  }
  if (workspaceMailbox !== configuredMailbox) {
    return { status: 'mailbox_mismatch', label: 'Mailbox binding mismatch', message: 'This workspace is bound to a different Gmail identity.' }
  }
  return { status: 'connected', label: 'Connected', message: 'Gmail connected.' }
}
export function mode(s) {
  return emailConnectionState(s).status === 'connected' ? 'Gmail' : 'Email not connected'
}
export function permitted(address) {
  if (!(env.ALLOWED_BUYER_EMAILS || '').trim()) return true // The owner approves the exact saved buyer on each versioned draft.
  return (env.ALLOWED_BUYER_EMAILS || '')
    .toLowerCase()
    .split(',')
    .map((x) => x.trim())
    .includes(address.toLowerCase())
}
export function checkLive(s, email) {
  const state = emailConnectionState(s)
  requireThat(state.status === 'connected', 409, state.message)
  if (email)
    requireThat(permitted(email), 403, 'Buyer is outside the configured test recipient list.')
}
