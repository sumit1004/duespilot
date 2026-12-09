import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { randomUUID, createHash } from 'node:crypto'
import { env, one, query, tx, exclusive, requireThat, fail, activity } from './db.js'
import { invoice, settings, cancelDrafts, reminder, task } from './ledger.js'
import { today, cents, reminderBlock, shiftDate } from './domain.js'
import { checkLive, mode, permitted } from './transport.js'
import { runAgent } from './agent.js'
import { upload } from './files.js'
import { normalizeEmailContent, detectAutomatedEmail, isClosingAcknowledgementOnly } from './normalize.js'
import { getEffectiveRecoveryMode, evaluateCommunicationPolicy } from './policy.js'
import { isSessionReady, sendWhatsAppWebMessage } from './workforce/whatsappWeb.js'
const auth = () => ({ user: env.EMAIL_USER, pass: env.EMAIL_APP_PASSWORD })
const smtp = () =>
  nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: auth(),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
export { smtp as gmailTransport }
const imap = () =>
  new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: auth(),
    logger: false,
    connectionTimeout: 12000,
    socketTimeout: 30000,
  })
export async function sendConnectionTest(b, address, key) {
  const s = await settings(b)
  requireThat(!s.demo, 403, 'External email is disabled in Demo Mode.')
  checkLive(s, address)
  const saved = await one(
    'SELECT id FROM live_invoice_balances WHERE business_id=? AND email=? AND archived=0 LIMIT 1',
    [b, address],
  )
  requireThat(
    saved ||
      address === s.mailbox ||
      (env.ALLOWED_BUYER_EMAILS || '')
        .toLowerCase()
        .split(',')
        .map((v) => v.trim())
        .includes(address),
    403,
    'Choose the connected mailbox, an allowed test recipient or a confirmed invoice buyer.',
  )
  await query(
    "INSERT INTO mail_diagnostics(business_id,request_key,address,state) VALUES(?,?,?,'Submitting')",
    [b, key, address],
  )
  try {
    const sent = await smtp().sendMail({
      from: s.mailbox,
      to: address,
      subject: 'DuesPilot AI — Live Email Connection Test',
      text: 'This is a test email confirming the live email integration of DuesPilot AI. No payment is required.',
    })
    requireThat(
      sent.accepted?.some((a) => String(a).toLowerCase() === address),
      502,
      'Recipient not accepted.',
    )
    await query(
      "UPDATE mail_diagnostics SET state='Accepted',message_id=? WHERE business_id=? AND request_key=?",
      [sent.messageId, b, key],
    )
    return { summary: 'Test email accepted by Gmail SMTP.' }
  } catch {
    await query(
      "UPDATE mail_diagnostics SET state='Uncertain' WHERE business_id=? AND request_key=?",
      [b, key],
    )
    throw fail(502, 'Test submission unconfirmed. Check the Sent mailbox before trying again.')
  }
}
export async function testMailbox(s) {
  checkLive(s)
  return probeCredentials()
}
export async function probeCredentials() {
  requireThat(
    env.EMAIL_USER && env.EMAIL_APP_PASSWORD,
    409,
    'Set Gmail credentials in backend/.env.',
  )
  const results = await Promise.allSettled([
    smtp().verify(),
    (async () => {
      const c = imap()
      c.on('error', () => {})
      try {
        await c.connect()
      } finally {
        await c.logout().catch(() => {})
      }
    })(),
  ])
  return Object.fromEntries(
    ['SMTP', 'IMAP'].map((k, i) => [
      k,
      results[i].status === 'fulfilled'
        ? 'Connected'
        : results[i].reason?.code === 'EAUTH' || results[i].reason?.authenticationFailed
          ? 'Authentication failed. Check the Gmail address and App Password.'
          : 'Connection failed. Check Gmail access, TLS and network reachability.',
    ]),
  )
}
async function validateDraft(db, b, d) {
  const i = await invoice(b, d.invoice_id, db, true),
    s = await settings(b, db)
  requireThat(!s.demo, 403, 'External messages are disabled in Demo Mode.')
  if (d.kind === 'Acknowledgement') {
    const hasVerifiedCredit = cents(i.verified || 0) > 0n || cents(i.test_verified || 0) > 0n
    requireThat(
      !i.archived &&
        s.active &&
        !i.disputed &&
        cents(i.outstanding) === cents(d.balance) &&
        (cents(i.outstanding) === 0n || hasVerifiedCredit),
      409,
      'Invoice balance changed or has an open dispute.',
    )
  } else {
    requireThat(
      !i.archived &&
        !i.paused &&
        s.active &&
        cents(i.outstanding) > 0n &&
        cents(i.outstanding) === cents(d.balance),
      409,
      'Invoice changed or reminders are paused.',
    )
  }
  const isWhatsApp = d.transport === 'WhatsApp' || d.channel === 'whatsapp'
  if (isWhatsApp) {
    requireThat(
      i.buyer_phone && i.whatsapp_consent && d.address === i.buyer_phone,
      409,
      'Buyer WhatsApp number or consent changed. Generate a new draft.',
    )
    requireThat(
      isSessionReady(b),
      409,
      'WhatsApp is disconnected. Connect WhatsApp in Workforce → Notifications before sending.',
    )
  } else {
    requireThat(i.email === d.address, 409, 'Buyer recipient changed. Generate a new draft.')
    const currentTransport = mode(s)
    requireThat(
      currentTransport === d.transport,
      409,
      currentTransport === 'Email not connected'
        ? 'Gmail is disconnected. Reconnect the authorized mailbox before sending.'
        : 'Email transport changed. Generate a new draft for the selected channel.',
    )
  }
  if (d.kind === 'Reminder') {
    const blocked = reminderBlock(i, s)
    requireThat(!blocked, 409, blocked)
  }
  if (!isWhatsApp) checkLive(s, i.email)
  let attachment
  if (d.document_id) {
    attachment = await one(
      "SELECT name,bytes,mime FROM documents WHERE id=? AND invoice_id=? AND business_id=? AND kind='Original'",
      [d.document_id, i.id, b],
      db,
    )
    requireThat(attachment, 409, 'Original invoice attachment unavailable.')
  }
  let paymentLink = null
  if (d.payment_link_id) {
    const { readRazorpayConfig } = await import('./razorpay.js')
    const cfg = readRazorpayConfig()
    requireThat(
      cfg.enabled && Number(b) === cfg.workspaceId,
      409,
      'Payment gateway not connected for this workspace.',
    )
    paymentLink = await one(
      'SELECT * FROM payment_links WHERE id=? AND business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=?',
      [d.payment_link_id, b, i.id, cfg.providerAccountId, cfg.mode],
      db,
    )
    const linkRem = paymentLink
      ? BigInt(paymentLink.amount_paise) - BigInt(paymentLink.amount_paid_paise)
      : 0n
    requireThat(
      paymentLink &&
        ['created', 'partially_paid'].includes(paymentLink.status) &&
        (!paymentLink.expires_at ||
          Date.parse(String(paymentLink.expires_at).replace(' ', 'T') + 'Z') > Date.now()) &&
        linkRem > 0n &&
        linkRem <= cents(i.outstanding) &&
        (linkRem === cents(i.outstanding) || Boolean(paymentLink.is_tranche)),
      409,
      'Attached Razorpay payment link expired or no longer matches the unpaid balance.',
    )
  }
  return { i, s, attachment, paymentLink }
}
function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
function buildPaymentEmailHtml(s, i, bodyText, paymentLink) {
  const paragraphs = String(bodyText || '')
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;line-height:1.55;color:#1f2933;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  if (!paymentLink?.short_url) {
    return [
      '<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#1f2933;">',
      paragraphs,
      `<div style="font-size:12px;color:#6c757d;margin-top:16px;padding-top:10px;border-top:1px solid #e9efec;">Sent via DuesPilot AI on behalf of ${escapeHtml(s.name)}</div>`,
      '</div>',
    ].join('')
  }
  const url = escapeHtml(paymentLink.short_url)
  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#1f2933;">',
    paragraphs,
    '<div style="margin:20px 0;padding:16px;border:1px solid #d1e7dd;border-radius:8px;background:#f8fbf9;">',
    paymentLink.is_test || paymentLink.provider_mode === 'test'
      ? '<div style="font-size:11px;font-weight:700;color:#856018;background:#fff4d8;display:inline-block;padding:3px 8px;border-radius:99px;margin-bottom:8px;">Razorpay Test Mode &middot; No real money will be deducted</div>'
      : '',
    `<div style="font-size:13px;color:#495057;margin-bottom:6px;">Invoice <strong>${escapeHtml(i.number)}</strong> &middot; Balance due: <strong>INR ${escapeHtml(i.outstanding)}</strong>${paymentLink.is_tranche ? ` &middot; This link collects <strong>INR ${escapeHtml(paymentLink.amount)}</strong>` : ''}</div>`,
    `<a href="${url}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:11px 22px;background:#087f5b;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;font-size:14px;">Pay Invoice Now</a>`,
    `<div style="font-size:12px;color:#6c757d;margin-top:10px;word-break:break-all;">Or open secure Razorpay link: <a href="${url}" style="color:#087f5b;">${url}</a></div>`,
    '</div>',
    `<div style="font-size:12px;color:#6c757d;">Sent via DuesPilot AI on behalf of ${escapeHtml(s.name)}</div>`,
    '</div>',
  ].join('')
}

async function submitApprovalInternal(b, id, version, makeTransport = smtp, opts = { isAutomatic: false }) {
  const stub = await one('SELECT invoice_id FROM approvals WHERE business_id=? AND id=?', [b, id])
  requireThat(stub, 404, 'Draft not found.')
  const msgId = '<' + randomUUID() + '@duespilot.local>'
  const d = await tx(async (db) => {
    const invLocked = await invoice(b, stub.invoice_id, db, true)
    const d = await one(
      'SELECT * FROM approvals WHERE business_id=? AND id=? FOR UPDATE',
      [b, id],
      db,
    )
    requireThat(
      d.state === 'Pending' && d.version === version,
      409,
      'Draft already processed or changed. Reload it.',
    )
    const { s, paymentLink } = await validateDraft(db, b, d)
    if (opts.isAutomatic) {
      const modeCheck = getEffectiveRecoveryMode(s, invLocked)
      const incoming = d.in_reply_to_email_id
        ? await one('SELECT * FROM emails WHERE business_id=? AND id=?', [b, d.in_reply_to_email_id], db)
        : null
      const policyCheck = await evaluateCommunicationPolicy({
        db,
        businessId: b,
        settings: s,
        invoice: invLocked,
        kind: d.kind,
        processingSource: d.processing_source,
        channel: d.transport === 'WhatsApp' ? 'whatsapp' : 'gmail',
        subject: d.subject,
        body: d.body,
        recipient: d.address,
        documentId: d.document_id,
        paymentLink,
        incomingEmail: incoming,
      })
      if (modeCheck.effectiveMode !== 'automatic' || policyCheck.decision !== 'auto_send') {
        await query(
          "UPDATE approvals SET delivery_mode='Manual',policy_decision=?,policy_reason=?,version=version+1 WHERE id=? AND business_id=?",
          [policyCheck.decision, policyCheck.reason.slice(0, 300), id, b],
          db,
        )
        return { abortedToManual: true, reason: policyCheck.reason }
      }
    }
    await query(
      "UPDATE approvals SET state='Sending',smtp_result=?,delivery_mode=? WHERE id=? AND business_id=?",
      [msgId, opts.isAutomatic ? 'Automatic' : 'Manual', id, b],
      db,
    )
    return d
  })
  if (d?.abortedToManual) {
    return { state: 'Pending', abortedToManual: true, reason: d.reason }
  }
  let submitting = false
  try {
    return await tx(async (db) => {
      const { i, s, attachment, paymentLink } = await validateDraft(db, b, d)
      submitting = true
      const priorMsgs = await query(
        'SELECT message_id FROM emails WHERE business_id=? AND invoice_id=? ORDER BY id ASC',
        [b, i.id],
        db,
      )
      const threadIds = priorMsgs.map((m) => m.message_id).filter(Boolean)
      const inReplyTo = threadIds.length ? threadIds[threadIds.length - 1] : undefined
      const plainText =
        paymentLink?.short_url && !d.body.includes(paymentLink.short_url)
          ? `${d.body}\n\nPay online securely via Razorpay: ${paymentLink.short_url}`
          : d.body
      const isWhatsApp = d.transport === 'WhatsApp' || d.channel === 'whatsapp'
      let storedMsgId = msgId
      let responseText = ''
      let providerId = null
      let extChatId = null

      if (isWhatsApp) {
        const waId = await sendWhatsAppWebMessage(b, {
          toMobile: i.buyer_phone,
          text: plainText,
          attachment: attachment
            ? { name: attachment.name, mime: attachment.mime, data: attachment.bytes }
            : null,
        })
        storedMsgId = 'wa:' + waId
        providerId = waId
        responseText = 'WhatsApp submitted: ' + waId
        extChatId = String(i.buyer_phone || '').replace(/\D/g, '') + '@c.us'
      } else {
        const htmlBody = buildPaymentEmailHtml(s, i, d.body, paymentLink)
        const sent = await makeTransport().sendMail({
          from: env.EMAIL_USER,
          to: i.email,
          subject: d.subject,
          text: plainText,
          ...(htmlBody ? { html: htmlBody } : {}),
          messageId: msgId,
          ...(inReplyTo ? { inReplyTo, references: threadIds.slice(-10) } : {}),
          attachments: attachment
            ? [
                {
                  filename: attachment.name,
                  content: attachment.bytes,
                  contentType: attachment.mime,
                },
              ]
            : [],
        })
        requireThat(
          sent.accepted?.some((a) => String(a).toLowerCase() === i.email),
          502,
          'SMTP did not accept the message.',
        )
        storedMsgId = sent.messageId || msgId
        responseText = String(sent.response).slice(0, 500)
      }

      const state = 'Accepted'
      const deliveryMode = opts.isAutomatic ? 'Automatic' : 'Manual'
      await query(
        'INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,normalized_body,message_id,document_id,processing_source,delivery_mode,approval_id,provider_status,external_chat_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          b,
          i.id,
          'Outgoing',
          isWhatsApp ? 'WhatsApp' : d.transport,
          isWhatsApp ? i.buyer_phone : i.email,
          d.subject,
          plainText,
          plainText,
          storedMsgId,
          d.document_id,
          d.processing_source || 'AI',
          deliveryMode,
          id,
          isWhatsApp ? 'Submitted' : 'Accepted',
          extChatId,
        ],
        db,
      )
      await query(
        'UPDATE approvals SET state=?,smtp_result=?,delivery_mode=?,provider_message_id=?,provider_status=? WHERE business_id=? AND id=?',
        [state, responseText, deliveryMode, providerId, isWhatsApp ? 'Submitted' : 'Accepted', b, id],
        db,
      )
      if (d.in_reply_to_email_id) {
        await query(
          "UPDATE emails SET processing_status='Processed' WHERE business_id=? AND id=?",
          [b, d.in_reply_to_email_id],
          db,
        )
      }
      if (d.kind === 'Reminder') await reminder(db, b, i.id, shiftDate(today(), Number(s?.interval_days || 7)))
      await activity(
        db,
        b,
        i.id,
        opts.isAutomatic
          ? isWhatsApp
            ? 'whatsapp_auto_sent'
            : 'email_auto_sent'
          : isWhatsApp
            ? 'whatsapp_approved'
            : 'email_approved',
        opts.isAutomatic
          ? `Automatically sent (${d.kind}) via ${isWhatsApp ? 'WhatsApp' : 'Gmail SMTP'} (${d.processing_source || 'Policy'}).`
          : `Approved ${isWhatsApp ? 'WhatsApp message submitted' : 'email accepted by Gmail SMTP'}.`,
      )
      return { state, deliveryMode }
    })
  } catch (e) {
    await query("UPDATE approvals SET state=? WHERE id=? AND business_id=? AND state='Sending'", [
      submitting ? 'Uncertain' : 'Cancelled',
      id,
      b,
    ])
    throw fail(
      409,
      submitting
        ? 'SMTP submission is uncertain. Check the dedicated Sent mailbox before resolving.'
        : e.status
          ? e.message
          : 'Approval failed. Review the invoice.',
    )
  }
}

export async function approve(b, id, version, makeTransport = smtp) {
  const res = await submitApprovalInternal(b, id, version, makeTransport, { isAutomatic: false })
  return { state: res.state }
}

export async function dispatchAutomaticApproval(b, id, makeTransport = smtp) {
  const row = await one('SELECT version FROM approvals WHERE business_id=? AND id=?', [b, id])
  if (!row) return { state: 'Cancelled' }
  return submitApprovalInternal(b, id, row.version, makeTransport, { isAutomatic: true })
}

export async function sendManualEmail(
  b,
  invoiceId,
  {
    subject,
    body,
    channel = 'gmail',
    attachOriginal = false,
    includePaymentLink = false,
    makeTransport = smtp,
  },
) {
  const s = await settings(b)
  requireThat(!s.demo, 403, 'External messages are disabled in Demo Mode.')
  const i = await invoice(b, invoiceId)
  requireThat(!i.archived, 409, 'Invoice is archived.')
  const isWa = channel === 'whatsapp'
  if (isWa) {
    requireThat(
      i.buyer_phone && i.whatsapp_consent,
      422,
      'Buyer WhatsApp number and consent are required.',
    )
    requireThat(
      isSessionReady(b),
      409,
      'WhatsApp is disconnected. Connect WhatsApp in Workforce → Notifications first.',
    )
  } else {
    requireThat(mode(s) === 'Gmail', 409, 'Connect your business Gmail mailbox first.')
    checkLive(s, i.email)
  }

  let attachment = null
  if (attachOriginal) {
    attachment = await one(
      "SELECT id,name,bytes,mime FROM documents WHERE invoice_id=? AND business_id=? AND kind='Original' ORDER BY id LIMIT 1",
      [i.id, b],
    )
    requireThat(attachment, 409, 'Original invoice attachment unavailable.')
  }
  let paymentLink = null
  if (includePaymentLink && cents(i.outstanding) > 0n) {
    const { getOrCreatePaymentLink } = await import('./razorpay.js')
    const res = await getOrCreatePaymentLink(b, i.id)
    paymentLink = res?.link || null
  }
  const cleanBody = String(body || '').trim()
  const approvalInsert = await tx(async (db) => {
    const r = await query(
      "INSERT INTO approvals(business_id,invoice_id,kind,address,subject,body,reason,document_id,payment_link_id,balance,transport,channel,recipient_phone,delivery_mode,processing_source,policy_decision,policy_reason) VALUES(?,?,'Clarification',?,?,?,?,?,?,?,?,?,?,'Manual','Owner','manual_compose',?)",
      [
        b,
        i.id,
        isWa ? i.buyer_phone : i.email,
        String(subject || `WhatsApp message · ${i.number}`).trim(),
        cleanBody,
        isWa
          ? 'Manual WhatsApp message sent by owner from conversation composer.'
          : 'Manual email sent by owner from conversation composer.',
        attachment?.id || null,
        paymentLink?.id || null,
        i.outstanding,
        isWa ? 'WhatsApp' : mode(s),
        isWa ? 'whatsapp' : 'gmail',
        isWa ? i.buyer_phone : null,
        isWa
          ? 'Direct manual WhatsApp message composed by owner.'
          : 'Direct manual email composed by owner.',
      ],
      db,
    )
    return { id: r.insertId, version: 1 }
  })
  return submitApprovalInternal(b, approvalInsert.id, approvalInsert.version, makeTransport, {
    isAutomatic: false,
  })
}
export function matchMessage(candidates, from, subject, body, refs, outgoing) {
  const allowed = candidates.filter((i) => i.email.toLowerCase() === from)
  const linked = new Set(
    outgoing.filter((e) => refs.includes(e.message_id)).map((e) => e.invoice_id),
  )
  const text = subject + '\n' + body
  const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return allowed
    .filter(
      (i) =>
        linked.has(i.id) ||
        new RegExp('(?<![a-zA-Z0-9_-])' + literal(i.number) + '(?![a-zA-Z0-9_-])', 'i').test(text),
    )
    .map((i) => i.id)
}
export async function persistIncoming(
  db,
  b,
  id,
  {
    address,
    subject,
    body,
    html = '',
    headers = {},
    messageId,
    transport,
    at,
    attachments = [],
    externalChatId = null,
    forceSkipAnalysis = false,
  },
) {
  const i = await invoice(b, id, db, true)
  const isWa = transport === 'WhatsApp'
  requireThat(
    isWa ? i.buyer_phone === address : i.email === address,
    409,
    'Buyer contact changed.',
  )
  const exists = await one(
    'SELECT id FROM emails WHERE business_id=? AND message_id=?',
    [b, messageId],
    db,
  )
  if (exists) return null

  const norm = normalizeEmailContent({ body, html })
  const autoInfo = isWa
    ? { automated: false }
    : detectAutomatedEmail({ subject, body: norm.cleanText || body, address, headers })
  const priorAck = await one(
    "SELECT id FROM approvals WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' AND state='Accepted' LIMIT 1",
    [b, id],
    db,
  )
  const closingOnly =
    isClosingAcknowledgementOnly(norm.cleanText) && (Boolean(priorAck) || i.financial === 'Paid')

  const skipAnalysis =
    Boolean(forceSkipAnalysis) || i.financial === 'Paid' || i.archived || autoInfo.automated || closingOnly
  const analysisVal = skipAnalysis ? 'Done' : 'Pending'
  const procStatus = autoInfo.automated || closingOnly
    ? 'Processed'
    : skipAnalysis
      ? 'Processed'
      : 'Received'
  const procSource = autoInfo.automated || closingOnly ? 'Policy' : null

  const r = await query(
    "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,normalized_body,quoted_body,headers_json,message_id,created_at,analysis,processing_status,processing_source,is_read,provider_status,external_chat_id) VALUES(?,?,'Incoming',?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)",
    [
      b,
      id,
      transport,
      address,
      subject.slice(0, 250),
      String(body || '').slice(0, 12000),
      norm.cleanText.slice(0, 4000) || null,
      norm.quotedText.slice(0, 12000) || null,
      Object.keys(headers || {}).length ? JSON.stringify(headers) : null,
      messageId,
      at || new Date(),
      analysisVal,
      procStatus,
      procSource,
      isWa ? 'Received' : null,
      externalChatId ? String(externalChatId).slice(0, 64) : null,
    ],
    db,
  )
  if (autoInfo.automated) {
    await activity(db, b, id, 'auto_mail_ignored', `Ignored automated email: ${autoInfo.reason}`)
    if (autoInfo.kind === 'delivery_failure') {
      await task(
        db,
        b,
        id,
        'Clarification',
        today(),
        `Delivery failure notification received for ${address}. Verify buyer email address.`,
        'bounce:' + createHash('sha256').update(messageId).digest('hex').slice(0, 40),
      )
    }
  } else if (closingOnly) {
    await activity(
      db,
      b,
      id,
      'loop_prevented',
      'Closing acknowledgement reply ignored automatically to prevent reply loops.',
    )
  }
  for (const part of attachments.slice(0, 8)) {
    if (!part.content || part.content.length > 10 * 1024 * 1024) continue
    let f
    try {
      f = upload({ buffer: part.content, originalname: part.filename || 'Buyer attachment' })
    } catch {
      continue
    }
    const doc = await query(
      "INSERT INTO documents(business_id,invoice_id,name,kind,mime,bytes) VALUES(?,?,?,'Evidence',?,?)",
      [b, id, f.name, f.mime, f.bytes],
      db,
    )
    await query(
      'INSERT INTO email_documents(email_id,document_id) VALUES(?,?)',
      [r.insertId, doc.insertId],
      db,
    )
  }
  if (!autoInfo.automated && !closingOnly) {
    await cancelDrafts(db, b, id)
  }
  return r.insertId
}
export async function analyzePending(b) {
  const s = await settings(b)
  if (!s?.active) return
  const rows = await query(
    "SELECT e.id,e.invoice_id FROM emails e JOIN live_invoice_balances i ON i.id=e.invoice_id WHERE e.business_id=? AND e.analysis='Pending' AND e.processing_status IN ('Received','Queued') AND i.archived=0 AND i.outstanding>0 ORDER BY e.id LIMIT 10",
    [b],
  )
  for (const e of rows) {
    try {
      await runAgent(b, e.invoice_id, 'Reply', e.id)
    } catch {
      /* Run and retry state are persisted cleanly. */
    }
  }
}
export async function syncInbox(b, makeClient = imap) {
  return exclusive('duespilot:sync:' + b, async () => {
    const s = await settings(b)
    checkLive(s)
    const client = makeClient()
    client.on('error', () => {})
    let imported = 0
    try {
      await client.connect()
      const lock = await client.getMailboxLock('INBOX')
      try {
        const validity = String(client.mailbox.uidValidity)
        await query('INSERT IGNORE INTO email_sync_state(business_id) VALUES(?)', [b])
        const state = await one('SELECT * FROM email_sync_state WHERE business_id=?', [b])
        let cursor = state.uid_validity === validity ? Number(state.last_uid) : 0
        if (
          !state.uid_validity &&
          !(await one(
            "SELECT id FROM emails WHERE business_id=? AND transport='Gmail' AND direction='Outgoing' LIMIT 1",
            [b],
          ))
        ) {
          cursor = Math.max(0, Number(client.mailbox.uidNext || 1) - 1)
          await query('UPDATE email_sync_state SET uid_validity=?,last_uid=? WHERE business_id=?', [
            validity,
            cursor,
            b,
          ])
        }
        const candidates = await query(
          'SELECT id,number,email FROM live_invoice_balances WHERE business_id=? AND archived=0',
          [b],
        )
        const ids = client.mailbox.exists
          ? await client.search({ uid: cursor + 1 + ':*' }, { uid: true })
          : []
        for (const uid of (ids || []).filter((v) => v > cursor).slice(0, 60)) {
          const meta = await client.fetchOne(uid, { envelope: true, size: true }, { uid: true })
          const sender = meta?.envelope?.from?.[0]?.address?.toLowerCase()
          if (
            meta &&
            meta.size < 12 * 1024 * 1024 &&
            sender &&
            permitted(sender) &&
            candidates.some((i) => i.email === sender)
          ) {
            const raw = await client.fetchOne(
              uid,
              { source: true, internalDate: true },
              { uid: true },
            )
            if (raw) {
              const msg = await simpleParser(raw.source, {
                skipHtmlToText: true,
                skipTextToHtml: true,
                skipImageLinks: true,
              })
              const rawHeaders = {}
              if (msg.headers?.forEach) {
                msg.headers.forEach((v, k) => {
                  const key = String(k || '').toLowerCase()
                  if (['auto-submitted', 'x-auto-response-suppress', 'x-autoreply', 'x-autorespond', 'precedence', 'list-id', 'return-path'].includes(key)) {
                    rawHeaders[key] = typeof v === 'string' ? v : v?.value || String(v || '')
                  }
                })
              }
              const refs = [msg.inReplyTo, ...[msg.references || []].flat()]
                .filter(Boolean)
                .slice(0, 30)
              const outgoing = refs.length
                ? await query(
                    "SELECT invoice_id,message_id FROM emails WHERE business_id=? AND direction='Outgoing' AND transport='Gmail' AND message_id IN (" +
                      refs.map(() => '?').join(',') +
                      ')',
                    [b, ...refs],
                  )
                : []
              const matches = matchMessage(
                candidates,
                sender,
                msg.subject || '',
                msg.text || '',
                refs,
                outgoing,
              )
              const messageId = (msg.messageId || 'uid:' + validity + ':' + uid).slice(0, 400)
              if (matches.length === 1) {
                const saved = await tx((db) =>
                  persistIncoming(db, b, matches[0], {
                    address: sender,
                    subject: msg.subject || '',
                    body:
                      msg.text || 'Plain-text body unavailable. Please review the original email.',
                    html: msg.html || '',
                    headers: rawHeaders,
                    messageId,
                    transport: 'Gmail',
                    at: raw.internalDate,
                    attachments: msg.attachments,
                  }),
                )
                if (saved) imported++
              } else if (matches.length > 1) {
                for (const id of matches)
                  await tx((db) =>
                    task(
                      db,
                      b,
                      id,
                      'Clarification',
                      today(),
                      'Email references several invoices. Review the original mailbox thread.',
                      'match:' + createHash('sha256').update(messageId).digest('hex'),
                    ),
                  )
              }
            }
          }
          await query('UPDATE email_sync_state SET uid_validity=?,last_uid=? WHERE business_id=?', [
            validity,
            uid,
            b,
          ])
        }
        await query(
          'UPDATE email_sync_state SET last_success=UTC_TIMESTAMP(),error=NULL WHERE business_id=?',
          [b],
        )
      } finally {
        lock.release()
      }
    } catch {
      await query(
        "INSERT INTO email_sync_state(business_id,error) VALUES(?,'IMAP sync failed. Check mailbox settings.') ON DUPLICATE KEY UPDATE error=VALUES(error)",
        [b],
      )
      throw fail(503, 'IMAP sync failed. Check mailbox settings.')
    } finally {
      await client.logout().catch(() => {})
    }
    await analyzePending(b)
    return { imported }
  })
}
