import { one, env } from './db.js'
import { cents, reminderBlock } from './domain.js'
import { mode, permitted } from './transport.js'
import { detectAutomatedEmail, isClosingAcknowledgementOnly } from './normalize.js'
import { isSessionReady } from './workforce/whatsappWeb.js'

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
  channel = 'gmail',
  subject = '',
  body = '',
  recipient = '',
  documentId = null,
  paymentLink = null,
  incomingEmail = null,
  processingSource,
  hasSensitiveContext = false,
  isAmbiguous = false,
}) {
  const modeInfo = getEffectiveRecoveryMode(s, i)
  const outcome = (decision, reason, deliveryMode = 'Manual') => ({
    ...modeInfo,
    modeReason: modeInfo.reason,
    decision,
    reason,
    deliveryMode,
  })
  const effectiveChannel = channel === 'whatsapp' ? 'whatsapp' : 'gmail'
  const maxDailyAuto = Math.max(1, Number(env.MAX_AUTO_SENDS_PER_DAY || 5))
  const linkCooldownMin = Math.max(1, Number(env.AUTO_PAYMENT_LINK_COOLDOWN_MINUTES || 15))

  // 1. Fundamental authorization / block checks (apply in ALL modes)
  if (!s?.active || i.archived) {
    return outcome('block', 'Workspace recovery is paused or invoice is archived.')
  }
  if (effectiveChannel === 'whatsapp') {
    const targetPhone = String(recipient || i.buyer_phone || '').trim()
    if (!targetPhone || targetPhone !== String(i.buyer_phone || '').trim() || !i.whatsapp_consent) {
      return outcome('block', 'Buyer WhatsApp phone missing or WhatsApp consent not granted.')
    }
  } else {
    const targetEmail = String(recipient || i.email || '').toLowerCase()
    if (!targetEmail || targetEmail !== String(i.email || '').toLowerCase()) {
      return outcome('block', 'Recipient email does not match authorized buyer address.')
    }
  }
  if (!ALLOWED_AUTO_KINDS.has(kind)) {
    return outcome('require_approval', `Email category "${kind}" requires owner review.`)
  }
  if (kind === 'Document' && !documentId) {
    return outcome('require_approval', 'Original PDF attachment unavailable; owner must upload or confirm.')
  }
  if (kind === 'Acknowledgement') {
    const hasVerified = cents(i.verified || 0) > 0n || cents(i.test_verified || 0) > 0n
    if (cents(i.outstanding) > 0n && !hasVerified) {
      return outcome('block', 'Cannot acknowledge payment without a verified payment record.')
    }
  } else {
    if (i.paused) {
      return outcome('block', 'Reminders and collection messages are paused for this invoice.')
    }
    if (cents(i.outstanding) <= 0n) {
      return outcome('block', 'Invoice already has zero outstanding balance.')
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
    return outcome('require_approval', reasonMap[modeInfo.reason] || 'Manual approval mode active.')
  }

  // 3. Automatic mode safety gates — transport, allowlist, sensitive financial, disputes, loops, rate limits
  // A model can echo attacker-controlled links or payment instructions in otherwise ordinary prose.
  if (processingSource === 'AI') {
    return outcome('require_approval', 'Owner review required for model-written messages.')
  }
  if (effectiveChannel === 'whatsapp') {
    if (!isSessionReady(businessId)) {
      return outcome(
        'require_approval',
        'WhatsApp Web session is disconnected; message held for manual approval until reconnected.',
      )
    }
  } else {
    if (mode(s) !== 'Gmail') {
      return outcome(
        'require_approval',
        'Business Gmail mailbox is not connected; owner review required before sending.',
      )
    }
    const targetEmail = String(recipient || i.email || '').toLowerCase()
    if (!permitted(targetEmail)) {
      return outcome(
        'require_approval',
        'Recipient email is outside ALLOWED_BUYER_EMAILS; owner review required.',
      )
    }
  }
  if (i.disputed) {
    return outcome('require_approval', 'Invoice has an open dispute; owner approval required in Automatic mode.')
  }
  if (i.verifying || i.payment_review) {
    return outcome('require_approval', 'Open payment claim or reconciliation review requires owner approval.')
  }
  if (hasSensitiveContext || isAmbiguous) {
    return outcome('require_approval', 'Ambiguous or complex financial context requires owner approval.')
  }
  const combinedText = `${subject}\n${body}`
  if (SENSITIVE_OUTGOING_PATTERN.test(combinedText)) {
    return outcome('require_approval', 'Message mentions sensitive financial/legal terms; owner approval required.')
  }
  if (kind === 'Reminder') {
    const blocked = reminderBlock(i, s)
    if (blocked) {
      return outcome('block', blocked)
    }
  }
  if (kind === 'PaymentLink' && !paymentLink?.short_url) {
    return outcome('require_approval', 'No active verified Razorpay link available for automatic sharing.')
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
      return outcome('block', `Loop prevention: ${autoCheck.reason}`)
    }
    if (isClosingAcknowledgementOnly(incomingEmail.normalized_body || incomingEmail.body)) {
      const priorAck = await one(
        "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' AND state='Accepted' LIMIT 1",
        [businessId, i.id],
        db,
      )
      if (priorAck || cents(i.outstanding) === 0n) {
        return outcome(
          'block',
          'Loop prevention: buyer sent a brief closing thank-you after acknowledgement/settlement.',
        )
      }
    }
    const alreadyReplied = await one(
      "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND in_reply_to_email_id=? AND state IN ('Sending','Accepted','Uncertain') LIMIT 1",
      [businessId, i.id, incomingEmail.id],
      db,
    )
    if (alreadyReplied) {
      return outcome('block', 'Duplicate prevention: this incoming message was already answered automatically.')
    }
  }

  const dailyCount = await one(
    "SELECT COUNT(*) cnt FROM approvals WHERE business_id=? AND invoice_id=? AND delivery_mode='Automatic' AND state IN ('Sending','Accepted','Uncertain') AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 24 HOUR)",
    [businessId, i.id],
    db,
  )
  if (Number(dailyCount?.cnt || 0) >= maxDailyAuto) {
    return outcome(
      'require_approval',
      `Automatic 24h limit (${maxDailyAuto}) reached for invoice ${i.number}; requiring owner approval.`,
    )
  }

  if (kind === 'PaymentLink' && !incomingEmail) {
    const recentLinkSent = await one(
      "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND kind='PaymentLink' AND state IN ('Sending','Accepted','Uncertain') AND created_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? MINUTE) LIMIT 1",
      [businessId, i.id, linkCooldownMin],
      db,
    )
    if (recentLinkSent) {
      return outcome(
        'block',
        `Payment link cooldown active (${linkCooldownMin}m) without a new buyer request.`,
      )
    }
  }

  return outcome(
    'auto_send',
    `Automatic recovery mode authorized routine ${kind} ${effectiveChannel === 'whatsapp' ? 'WhatsApp message' : 'email'}.`,
    'Automatic',
  )
}
