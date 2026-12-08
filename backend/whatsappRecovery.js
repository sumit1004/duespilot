import { createHash } from 'node:crypto'
import { one, query, tx, exclusive, activity, getWhatsAppLockName } from './db.js'
export { getWhatsAppLockName }
import { cents, today, normalizePhoneNumber } from './domain.js'
import { invoice, settings, task, cancelDrafts } from './ledger.js'
import { persistIncoming } from './mail.js'
import { runAgent } from './agent.js'
import {
  isSessionReady,
  registerIncomingMessageHandler,
  registerAckHandler,
} from './workforce/whatsappWeb.js'

const OPT_OUT_RE =
  /\b(stop\s+whatsapp|unsubscribe\s+whatsapp|stop\s+messaging|do\s+not\s+message|opt\s*out\s*(?:of\s*)?whatsapp)\b/i

let listenersRegistered = false

export function selectResponseChannel(invoiceRow, incomingRow = null, explicitChannel = null) {
  if (explicitChannel === 'whatsapp' || explicitChannel === 'gmail') return explicitChannel
  if (incomingRow?.transport === 'WhatsApp') {
    if (invoiceRow?.buyer_phone && invoiceRow?.whatsapp_consent) return 'whatsapp'
    return 'gmail'
  }
  if (incomingRow?.transport === 'Gmail') return 'gmail'
  const pref = String(invoiceRow?.preferred_channel || 'gmail').toLowerCase()
  const waAllowed = Boolean(invoiceRow?.buyer_phone && invoiceRow?.whatsapp_consent)
  if (pref === 'whatsapp') return waAllowed ? 'whatsapp' : 'gmail'
  if (pref === 'both' && waAllowed) {
    if (isSessionReady(invoiceRow.business_id)) return 'whatsapp'
    const lastDirWa = (invoiceRow.emails || []).some((e) => e.transport === 'WhatsApp')
    if (lastDirWa) return 'whatsapp'
  }
  return 'gmail'
}

function findInvoiceNumbersInText(candidates, text) {
  const clean = String(text || '')
  const literal = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return candidates
    .filter((i) =>
      new RegExp('(?<![a-zA-Z0-9_-])' + literal(i.number) + '(?![a-zA-Z0-9_-])', 'i').test(clean),
    )
    .map((i) => i.id)
}

export async function applyBuyerWhatsAppAck({ businessId, messageId, ack }) {
  if (!businessId || !messageId) return
  let nextStatus = null
  if (ack === 1) nextStatus = 'Sent'
  else if (ack === 2) nextStatus = 'Delivered'
  else if (ack >= 3) nextStatus = 'Read'
  else if (ack < 0) nextStatus = 'Failed'
  if (!nextStatus) return

  const prev =
    nextStatus === 'Sent'
      ? "'Submitted'"
      : nextStatus === 'Delivered'
        ? "'Submitted','Sent'"
        : "'Submitted','Sent','Delivered'"
  const prefixed = 'wa:' + String(messageId)
  await query(
    `UPDATE emails SET provider_status=? WHERE business_id=? AND transport='WhatsApp' AND message_id=? AND (provider_status IS NULL OR provider_status IN (${prev}))`,
    [nextStatus, businessId, prefixed],
  ).catch(() => {})
  await query(
    `UPDATE approvals SET provider_status=? WHERE business_id=? AND transport='WhatsApp' AND provider_message_id=? AND (provider_status IS NULL OR provider_status IN (${prev}))`,
    [nextStatus, businessId, String(messageId)],
  ).catch(() => {})
}

export async function handleIncomingBuyerWhatsApp({ businessId: b, msg, senderPhone }) {
  const rawPhone = normalizePhoneNumber(senderPhone || '')
  if (!rawPhone) return { ignored: true, reason: 'no_phone' }

  const rawId = String(msg?.id?._serialized || msg?.id?.id || '').trim()
  if (!rawId) return { ignored: true, reason: 'no_message_id' }
  const messageId = ('wa:' + rawId).slice(0, 400)

  return exclusive(getWhatsAppLockName(b, rawId, 'in'), async () => {
    const existing = await one(
      'SELECT id FROM emails WHERE business_id=? AND message_id=?',
      [b, messageId],
      undefined,
    )
    if (existing) return { ignored: true, reason: 'duplicate' }

    const biz = await one('SELECT id,demo FROM businesses WHERE id=?', [b])
    const s = await settings(b)
    if (!biz || biz.demo || !s?.active) return { ignored: true, reason: 'workspace_inactive' }

    const candidates = await query(
      `SELECT v.* FROM live_invoice_balances v
       WHERE v.business_id=? AND v.archived=0 AND v.buyer_phone=? AND v.whatsapp_consent=1
       ORDER BY v.id DESC`,
      [b, rawPhone],
    )
    if (!candidates.length) {
      return { ignored: true, reason: 'unknown_or_unconsented' }
    }

    const bodyText = String(msg?.body || '').trim()
    const isWorker = await one(
      'SELECT id FROM workforce_workers WHERE business_id=? AND mobile=? AND active=1 LIMIT 1',
      [b, rawPhone],
    )

    let quotedInvoiceId = null
    if (msg?.hasQuotedMsg && typeof msg.getQuotedMessage === 'function') {
      const qMsg = await msg.getQuotedMessage().catch(() => null)
      const qId = qMsg?.id?._serialized || qMsg?.id?.id
      if (qId) {
        const linked = await one(
          'SELECT invoice_id FROM emails WHERE business_id=? AND message_id=? LIMIT 1',
          [b, 'wa:' + String(qId)],
        )
        if (linked?.invoice_id && candidates.some((c) => c.id === linked.invoice_id)) {
          quotedInvoiceId = linked.invoice_id
        }
      }
    }

    const numberMatchedIds = findInvoiceNumbersInText(candidates, bodyText)
    const isOwner = await one('SELECT business_id FROM ops_config WHERE business_id=? AND owner_phone=? AND owner_verified=1',[b,rawPhone])
    if ((isWorker || isOwner) && !quotedInvoiceId && !numberMatchedIds.length) {
      return { ignored: true, reason: 'shared_role_requires_invoice_context' }
    }

    let resolvedIds = []
    if (quotedInvoiceId && (!numberMatchedIds.length || numberMatchedIds.includes(quotedInvoiceId))) {
      resolvedIds = [quotedInvoiceId]
    } else if (numberMatchedIds.length === 1) {
      resolvedIds = numberMatchedIds
    } else if (numberMatchedIds.length > 1) {
      resolvedIds = numberMatchedIds
    } else {
      const openUnpaid = candidates.filter((c) => cents(c.outstanding) > 0n)
      if (openUnpaid.length === 1) {
        resolvedIds = [openUnpaid[0].id]
      } else if (openUnpaid.length > 1) {
        resolvedIds = openUnpaid.map((c) => c.id)
      } else if (candidates.length === 1) {
        resolvedIds = [candidates[0].id]
      } else {
        resolvedIds = candidates.map((c) => c.id)
      }
    }

    if (resolvedIds.length > 1) {
      const hashKey = createHash('sha256').update(messageId).digest('hex').slice(0, 40)
      const numbersList = candidates
        .filter((c) => resolvedIds.includes(c.id))
        .map((c) => c.number)
        .slice(0, 8)
        .join(', ')
      for (const invId of resolvedIds) {
        await tx(async (db) => {
          await task(
            db,
            b,
            invId,
            'Clarification',
            today(),
            `Buyer WhatsApp reply from ${rawPhone} could match multiple invoices (${numbersList}). Ask buyer which invoice number they mean.`,
            `wa-multi:${hashKey}`,
          )
        })
      }
      return { matched: 0, multiInvoiceClarification: true, invoiceIds: resolvedIds }
    }

    const invoiceId = resolvedIds[0]
    const targetInv = candidates.find((c) => c.id === invoiceId)

    let attachments = []
    if (msg?.hasMedia && typeof msg.downloadMedia === 'function') {
      const media = await msg.downloadMedia().catch(() => null)
      if (media?.data) {
        const buf = Buffer.from(media.data, 'base64')
        if (buf.length > 0 && buf.length <= 10 * 1024 * 1024) {
          attachments.push({
            filename: media.filename || `whatsapp-evidence.${media.mimetype?.split('/')?.[1]?.split(';')?.[0] || 'bin'}`,
            content: buf,
          })
        }
      }
    }

    const optOutRequested = OPT_OUT_RE.test(bodyText)
    const msgTimestamp = msg?.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date()

    const emailId = await tx(async (db) => {
      if (optOutRequested) {
        await query(
          "UPDATE buyers SET whatsapp_consent=0,preferred_channel=IF(preferred_channel='whatsapp','gmail',preferred_channel) WHERE business_id=? AND id=?",
          [b, targetInv.buyer_id],
          db,
        )
        await cancelDrafts(db, b, invoiceId, false)
        await activity(
          db,
          b,
          invoiceId,
          'whatsapp_opt_out',
          `Buyer ${rawPhone} opted out of WhatsApp messages; WhatsApp consent revoked.`,
        )
      }
      return persistIncoming(db, b, invoiceId, {
        address: rawPhone,
        subject: `WhatsApp message · ${targetInv.number}`,
        body: bodyText || (attachments.length ? '[Media attachment received]' : ''),
        messageId,
        transport: 'WhatsApp',
        at: msgTimestamp,
        attachments,
        externalChatId: String(msg?.from || ''),
        forceSkipAnalysis: optOutRequested,
      })
    })

    if (emailId && !optOutRequested) {
      await runAgent(b, invoiceId, 'Reply', emailId).catch(() => {})
    }
    return { matched: 1, invoiceId, emailId, optOutRequested }
  })
}

import {routeOperations} from './operations.js'
export function registerWhatsAppBuyerListeners() {
  if (listenersRegistered) return
  listenersRegistered = true
  registerIncomingMessageHandler(async (incoming) => {
    const opsHandled = await routeOperations(incoming)
    if (opsHandled) return { handled: true, module: 'Operations / Workforce' }
    const buyerRes = await handleIncomingBuyerWhatsApp(incoming)
    return {
      handled: Boolean(buyerRes?.matched || buyerRes?.multiInvoiceClarification || buyerRes?.optOutRequested),
      module: 'Buyer Recovery',
      ignoredReason: buyerRes?.reason || '',
    }
  })
  registerAckHandler(applyBuyerWhatsAppAck)
}
