import { one, env } from './db.js'
import { cents, reminderBlock } from './domain.js'
import { mode, permitted } from './transport.js'
import { detectAutomatedEmail, isClosingAcknowledgementOnly } from './normalize.js'

const SENSITIVE_OUTGOING_PATTERN =
  /\b(legal notice|court|advocate|lawsuit|sue|police|criminal|waive|discount|reduce(?:d|s)? the (?:amount|invoice|balance)|settlement offer|credit note|refund|bank account changed|new bank|alternate account|new upi|transfer to another|wire to)\b/i

const ALLOWED_AUTO_KINDS = new Set([
  'Reminder',
  'Document',
  'PaymentLink',
  'Acknowledgement',
  'Clarification',
])

export function getEffectiveRecoveryMode(bizSettings, invoiceRow) {
  const wsMode = bizSettings?.recovery_mode === 'automatic' ? 'automatic' : 'manual'
  const override = invoiceRow?.recovery_mode_override || 'inherit'

  if (bizSettings?.autopilot_paused) {
    return { effectiveMode: 'manual', reason: 'autopilot_paused', workspaceMode: wsMode, override }
  }
  if (!bizSettings?.active) {
    return { effectiveMode: 'manual', reason: 'workspace_paused', workspaceMode: wsMode, override }
  }
  if (invoiceRow?.archived) {
    return { effectiveMode: 'manual', reason: 'invoice_archived', workspaceMode: wsMode, override }
  }
  if (invoiceRow?.paused) {
    return { effectiveMode: 'manual', reason: 'invoice_paused', workspaceMode: wsMode, override }
  }
  if (override === 'manual' || override === 'automatic') {
    return { effectiveMode: override, reason: 'invoice_override', workspaceMode: wsMode, override }
  }
  return { effectiveMode: wsMode, reason: 'workspace_setting', workspaceMode: wsMode, override }
}

export async function evaluateCommunicationPolicy({
  db,
  businessId,
  settings: s,
  invoice: i,
  kind,
  subject = '',
  body = '',
  recipient = '',
  documentId = null,
  paymentLink = null,
  incomingEmail = null,
  hasSensitiveContext = false,
  isAmbiguous = false,
}) {
  const modeInfo = getEffectiveRecoveryMode(s, i)
  const maxDailyAuto = Math.max(1, Number(env.MAX_AUTO_SENDS_PER_DAY || 5))
  const linkCooldownMin = Math.max(1, Number(env.AUTO_PAYMENT_LINK_COOLDOWN_MINUTES || 15))

  // 1. Fundamental authorization / block checks (apply in ALL modes)
  if (!s?.active || i.archived) {
    return { decision: 'block', reason: 'Workspace recovery is paused or invoice is archived.', deliveryMode: 'Manual', ...modeInfo }
  }
  const targetEmail = String(recipient || i.email || '').toLowerCase()
  if (!targetEmail || targetEmail !== String(i.email || '').toLowerCase()) {
    return { decision: 'block', reason: 'Recipient email does not match authorized buyer address.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (!ALLOWED_AUTO_KINDS.has(kind)) {
    return { decision: 'require_approval', reason: `Email category "${kind}" requires owner review.`, deliveryMode: 'Manual', ...modeInfo }
  }
  if (kind === 'Document' && !documentId) {
    return { decision: 'require_approval', reason: 'Original PDF attachment unavailable; owner must upload or confirm.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (kind === 'Acknowledgement') {
    const hasVerified = cents(i.verified || 0) > 0n || cents(i.test_verified || 0) > 0n
    if (cents(i.outstanding) > 0n && !hasVerified) {
      return { decision: 'block', reason: 'Cannot acknowledge payment without a verified payment record.', deliveryMode: 'Manual', ...modeInfo }
    }
  } else {
    if (i.paused) {
      return { decision: 'block', reason: 'Reminders and collection messages are paused for this invoice.', deliveryMode: 'Manual', ...modeInfo }
    }
    if (cents(i.outstanding) <= 0n) {
      return { decision: 'block', reason: 'Invoice already has zero outstanding balance.', deliveryMode: 'Manual', ...modeInfo }
    }
  }

  // 2. If Manual mode (workspace or invoice override or autopilot paused), stop at approval draft
  if (modeInfo.effectiveMode !== 'automatic') {
    const reasonMap = {
      autopilot_paused: 'Autopilot paused by owner; draft queued for manual approval.',
      invoice_paused: 'Invoice reminders paused; manual approval required.',
      invoice_override: 'Invoice recovery override is set to Manual; owner approval required.',
      workspace_setting: 'Workspace recovery mode is Manual; owner approval required.',
    }
    return {
      decision: 'require_approval',
      reason: reasonMap[modeInfo.reason] || 'Manual approval mode active.',
      deliveryMode: 'Manual',
      ...modeInfo,
    }
  }

  // 3. Automatic mode safety gates — transport, allowlist, sensitive financial, disputes, loops, rate limits
  if (mode(s) !== 'Gmail') {
    return { decision: 'require_approval', reason: 'Business Gmail mailbox is not connected; owner review required before sending.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (!permitted(targetEmail)) {
    return { decision: 'require_approval', reason: 'Recipient email is outside ALLOWED_BUYER_EMAILS; owner review required.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (i.disputed) {
    return { decision: 'require_approval', reason: 'Invoice has an open dispute; owner approval required in Automatic mode.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (i.verifying || i.payment_review) {
    return { decision: 'require_approval', reason: 'Open payment claim or reconciliation review requires owner approval.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (hasSensitiveContext || isAmbiguous) {
    return { decision: 'require_approval', reason: 'Ambiguous or complex financial context requires owner approval.', deliveryMode: 'Manual', ...modeInfo }
  }
  const combinedText = `${subject}\n${body}`
  if (SENSITIVE_OUTGOING_PATTERN.test(combinedText)) {
    return { decision: 'require_approval', reason: 'Message mentions sensitive financial/legal terms; owner approval required.', deliveryMode: 'Manual', ...modeInfo }
  }
  if (kind === 'Reminder') {
    const blocked = reminderBlock(i, s)
    if (blocked) {
      return { decision: 'block', reason: blocked, deliveryMode: 'Manual', ...modeInfo }
    }
  }
  if (kind === 'PaymentLink' && !paymentLink?.short_url) {
    return { decision: 'require_approval', reason: 'No active verified Razorpay link available for automatic sharing.', deliveryMode: 'Manual', ...modeInfo }
  }

  // 4. Loop prevention: auto-responders, thank-you closing loops, reply deduplication, daily caps
  if (incomingEmail) {
    let hdrs = {}
    try {
      hdrs = typeof incomingEmail.headers_json === 'string' ? JSON.parse(incomingEmail.headers_json) : incomingEmail.headers_json || {}
    } catch {
      hdrs = {}
    }
    const autoCheck = detectAutomatedEmail({
      subject: incomingEmail.subject,
      body: incomingEmail.body,
      address: incomingEmail.address,
      headers: hdrs,
    })
    if (autoCheck.automated) {
      return { decision: 'block', reason: `Loop prevention: ${autoCheck.reason}`, deliveryMode: 'Manual', ...modeInfo }
    }
    if (isClosingAcknowledgementOnly(incomingEmail.normalized_body || incomingEmail.body)) {
      const priorAck = await one(
        "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' AND state='Accepted' LIMIT 1",
        [businessId, i.id],
        db,
      )
      if (priorAck || cents(i.outstanding) === 0n) {
        return { decision: 'block', reason: 'Loop prevention: buyer sent a brief closing thank-you after acknowledgement/settlement.', deliveryMode: 'Manual', ...modeInfo }
      }
    }
    const alreadyReplied = await one(
      "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND in_reply_to_email_id=? AND state IN ('Sending','Accepted','Uncertain') LIMIT 1",
      [businessId, i.id, incomingEmail.id],
      db,
    )
    if (alreadyReplied) {
      return { decision: 'block', reason: 'Duplicate prevention: this incoming message was already answered automatically.', deliveryMode: 'Manual', ...modeInfo }
    }
  }

  const dailyCount = await one(
    "SELECT COUNT(*) cnt FROM approvals WHERE business_id=? AND invoice_id=? AND delivery_mode='Automatic' AND state IN ('Sending','Accepted','Uncertain') AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",
    [businessId, i.id],
    db,
  )
  if (Number(dailyCount?.cnt || 0) >= maxDailyAuto) {
    return {
      decision: 'require_approval',
      reason: `Automatic 24h limit (${maxDailyAuto}) reached for invoice ${i.number}; requiring owner approval.`,
      deliveryMode: 'Manual',
      ...modeInfo,
    }
  }

  if (kind === 'PaymentLink' && !incomingEmail) {
    const recentLinkSent = await one(
      "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND kind='PaymentLink' AND state IN ('Sending','Accepted','Uncertain') AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? MINUTE) LIMIT 1",
      [businessId, i.id, linkCooldownMin],
      db,
    )
    if (recentLinkSent) {
      return {
        decision: 'block',
        reason: `Payment link cooldown active (${linkCooldownMin}m) without a new buyer request.`,
        deliveryMode: 'Manual',
        ...modeInfo,
      }
    }
  }

  return {
    decision: 'auto_send',
    reason: `Automatic recovery mode authorized routine ${kind} email.`,
    deliveryMode: 'Automatic',
    ...modeInfo,
  }
}
