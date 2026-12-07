import { env, requireThat } from './db.js'
export function mode(s) {
  return !s.demo &&
    env.LIVE_EMAIL_ENABLED === 'true' &&
    env.EMAIL_USER &&
    env.EMAIL_APP_PASSWORD &&
    s.mailbox === env.EMAIL_USER.toLowerCase().trim()
    ? 'Gmail'
    : 'Email not connected'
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
  requireThat(
    mode(s) === 'Gmail' && env.EMAIL_APP_PASSWORD,
    409,
    'Live mailbox is not connected to this workspace.',
  )
  if (email)
    requireThat(permitted(email), 403, 'Buyer is outside the configured test recipient list.')
}
