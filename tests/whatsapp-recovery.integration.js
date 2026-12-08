import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID, createHmac } from 'node:crypto'
import request from 'supertest'
import * as XLSX from 'xlsx'
import { PDFParse } from 'pdf-parse'
import { createApp } from '../backend/server.js'
import { env, query, one, pool, exclusive } from '../backend/db.js'
import { samplePDF, sampleRow } from './fixtures.js'
import { setAiClientFactory } from '../backend/ai.js'
import { setRazorpayClientFactory, reconcilePendingPayments } from '../backend/razorpay.js'
import { setWhatsAppWebFactory, getSessionStatus } from '../backend/workforce/whatsappWeb.js'
import { persistIncoming, approve } from '../backend/mail.js'
import { runAgent } from '../backend/agent.js'
import { registerWhatsAppBuyerListeners } from '../backend/whatsappRecovery.js'
import { deliverOne } from '../backend/workforce/service.js'
import { details } from '../backend/ledger.js'
import { today, shiftDate } from '../backend/domain.js'

if (!/_(qa|test)$/.test(process.env.DB_NAME || '')) {
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
}

registerWhatsAppBuyerListeners()
const app = createApp()
const newClient = () => ({ http: request.agent(app), csrf: '' })
function makeInvRow(number, overrides = {}) {
  return {
    ...sampleRow(0),
    number,
    is_test: true,
    ...overrides,
  }
}

async function waitFor(predicate, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = await predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, 30))
  }
  return null
}

async function call(c, method, url, v) {
  let req = c.http[method]('/api' + url).set('X-CSRF-Token', c.csrf)
  if (v !== undefined) req = req.send(v)
  const r = await req
  if (r.body?.csrf) c.csrf = r.body.csrf
  return r
}

async function signup(c, businessName) {
  await call(c, 'get', '/auth/me')
  const r = await call(c, 'post', '/auth/signup', {
    name: 'WhatsApp QA Owner',
    business: businessName,
    email: randomUUID() + '@example.invalid',
    password: 'StrongPassword99!',
    confirm: 'StrongPassword99!',
  })
  assert.equal(r.status, 201, r.text)
  return { userId: r.body.user.id, b: r.body.user.business_id }
}

function makeFakeWaClient(sentMessages, onSend) {
  const client = new EventEmitter()
  client.info = { wid: { user: '919229923377' }, pushname: 'Sumit' }
  let seq = 1
  client.initialize = async () => {
    setTimeout(() => {
      client.emit('authenticated')
      client.emit('ready')
    }, 10)
  }
  client.getContactLidAndPhone = async (ids) =>
    ids.map((id) => ({
      lid: id,
      pn: id === '134347365552361@lid' ? '919555544444@c.us' : '',
    }))
  client.getNumberId = async (digits) => ({ _serialized: `${digits}@c.us`, user: digits })
  client.sendMessage = async (chatId, content, options = {}) => {
    if (onSend?.failNext) {
      onSend.failNext = false
      throw new Error('Transient WhatsApp send error')
    }
    const id = 'wa_msg_' + seq++
    const isMedia = Boolean(content && typeof content === 'object' && content.mimetype && content.data)
    sentMessages.push({
      id,
      chatId,
      content: isMedia ? (options?.caption || '') : String(content || ''),
      hasMedia: isMedia,
      caption: options?.caption || null,
      filename: isMedia ? (content.filename || null) : null,
      mimetype: isMedia ? (content.mimetype || null) : null,
    })
    return { id: { _serialized: id, id } }
  }
  client.logout = async () => {}
  client.destroy = async () => {}
  return client
}

test('End-to-end two-way WhatsApp buyer recovery, Razorpay settlement, multi-channel coordination, and isolation', async (t) => {
  const savedEnv = { ...env }
  const sentMessages = []
  const waClients = new Map()
  const sendControl = { failNext: false }
  const rzpState = {
    links: new Map(),
    payments: new Map(),
    seq: 1,
  }
  const userIds = []

  setWhatsAppWebFactory((businessId) => {
    const client = makeFakeWaClient(sentMessages, sendControl)
    waClients.set(Number(businessId), client)
    return client
  })

  setRazorpayClientFactory(() => ({
    paymentLink: {
      async create(payload) {
        const id = 'plink_wa_' + rzpState.seq++
        const link = {
          id,
          reference_id: payload.reference_id,
          short_url: 'https://rzp.io/rzp/' + id,
          amount: payload.amount,
          amount_paid: 0,
          currency: payload.currency || 'INR',
          status: 'created',
          payments: [],
        }
        rzpState.links.set(id, link)
        return link
      },
      async fetch(id) {
        const l = rzpState.links.get(id)
        if (!l) throw Object.assign(new Error('Link not found'), { statusCode: 404 })
        return l
      },
      async cancel(id) {
        const l = rzpState.links.get(id)
        if (l) l.status = 'cancelled'
        return l || { id, status: 'cancelled' }
      },
      async all() {
        return { items: [...rzpState.links.values()] }
      },
    },
    payments: {
      async fetch(id) {
        const p = rzpState.payments.get(id)
        if (!p) throw Object.assign(new Error('Payment not found'), { statusCode: 404 })
        return p
      },
    },
  }))

  setAiClientFactory(() => ({
    models: {
      async list() {
        return (async function* () {
          yield {
            name: 'models/gemini-3.5-flash-lite',
            displayName: 'Gemini 3.5 Flash Lite',
            supportedActions: ['generateContent', 'countTokens'],
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
          }
        })()
      },
      async generateContent({ contents }) {
        const last = contents?.[contents.length - 1]
        if (last?.role === 'user' && Array.isArray(last?.parts) && last.parts.some((p) => p.functionResponse)) {
          return {
            text: 'Completed.',
            functionCalls: [],
            candidates: [{ content: { role: 'model', parts: [{ text: 'Completed.' }] } }],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, cachedContentTokenCount: 0 },
          }
        }
        const txt = String(contents?.[0]?.parts?.[0]?.text || JSON.stringify(contents))
        let incomingTxt = txt
        try {
          const parsed = JSON.parse(txt)
          const latestIn = (parsed?.invoice?.recent_messages || []).find((m) => m.direction === 'Incoming')
          if (latestIn?.body) incomingTxt = latestIn.body
        } catch {}
        const wrap = (calls, usage) => ({
          functionCalls: calls,
          candidates: [
            {
              content: {
                role: 'model',
                parts: calls.map((c, idx) => ({ functionCall: { id: 'c_' + idx, name: c.name, args: c.args } })),
              },
            },
          ],
          usageMetadata: usage,
        })
        if (/damaged|dispute the bill/i.test(incomingTxt)) {
          return wrap(
            [
              { name: 'create_dispute_review', args: { reason: 'Buyer reported damaged goods via WhatsApp.' } },
              {
                name: 'create_email_draft',
                args: {
                  kind: 'Clarification',
                  subject: 'Dispute Review Initiated',
                  body: 'Thank you for letting us know. We have flagged the quality issue for immediate review.',
                  reason: 'Confirm dispute logged from WhatsApp message.',
                },
              },
            ],
            { promptTokenCount: 250, candidatesTokenCount: 70, cachedContentTokenCount: 0 },
          )
        }
        if (/partial|commitment|Friday|2026-12-20/i.test(incomingTxt)) {
          return wrap(
            [
              { name: 'save_payment_commitment', args: { amount: '10000.00', promised_on: '2026-12-20' } },
              {
                name: 'create_email_draft',
                args: {
                  kind: 'Clarification',
                  subject: 'Payment Promise Noted',
                  body: 'Thank you for committing INR 10,000.00 on 2026-12-20.',
                  reason: 'Confirm dated promise via WhatsApp.',
                },
              },
            ],
            { promptTokenCount: 240, candidatesTokenCount: 65, cachedContentTokenCount: 0 },
          )
        }
        return wrap(
          [
            {
              name: 'create_email_draft',
              args: {
                kind: 'Clarification',
                subject: 'Invoice Clarification',
                body: 'Thank you for contacting us regarding your invoice.',
                reason: 'Routine AI response.',
              },
            },
          ],
          { promptTokenCount: 180, candidatesTokenCount: 40, cachedContentTokenCount: 0 },
        )
      },
    },
  }))

  const c1 = newClient()
  const c2 = newClient()

  try {
    const owner1 = await signup(c1, 'Workspace One WA')
    userIds.push(owner1.userId)
    const owner2 = await signup(c2, 'Workspace Two WA')
    userIds.push(owner2.userId)
    const b = owner1.b
    const b2 = owner2.b

    env.LIVE_EMAIL_ENABLED = 'false'
    env.EMAIL_USER = `wa-sender-${b}@example.invalid`
    env.GEMINI_API_KEY = 'fake-gemini-key'
    env.RAZORPAY_ENABLED = 'true'
    env.RAZORPAY_MODE = 'test'
    env.RAZORPAY_KEY_ID = 'rzp_test_wa_key'
    env.RAZORPAY_KEY_SECRET = 'rzp_test_wa_secret'
    env.RAZORPAY_WEBHOOK_ENABLED = 'true'
    env.RAZORPAY_WEBHOOK_SECRET = 'rzp_wh_wa_secret'
    env.RAZORPAY_POLLING_ENABLED = 'false'
    env.RAZORPAY_WORKSPACE_ID = String(b)
    env.RAZORPAY_EXPECTED_ACCOUNT_ID = ''
    env.PUBLIC_BASE_URL = 'http://localhost:5000'

    await query('UPDATE businesses SET mailbox=? WHERE id=?', [env.EMAIL_USER, b])
    await query('UPDATE business_settings SET max_reminders=10, interval_days=1 WHERE business_id IN (?,?)', [b, b2])

    // 1. Connect shared WhatsApp Web session via existing Workforce endpoint (Test #1)
    const waConnectRes = await call(c1, 'post', '/workforce/whatsapp/connect', {})
    assert.equal(waConnectRes.status, 200, waConnectRes.text)
    await new Promise((r) => setTimeout(r, 40))
    const waStatus = await getSessionStatus(b)
    assert.equal(waStatus.connected, true)
    assert.equal(waStatus.phoneNumber, '+919229923377')
    assert.equal(waClients.has(b), true)

    const client1 = waClients.get(b)

    // 2. Existing invoice defaults to gmail; new invoice stores normalized phone + consent + channel (Test #2, #3)
    const rPlain = await call(c1, 'post', '/invoices', makeInvRow('INV-GMAIL-01', { buyer: 'Gmail Only Co' }))
    assert.equal(rPlain.status, 201, rPlain.text)
    const invGmail = await details(b, rPlain.body.id)
    assert.equal(invGmail.preferred_channel, 'gmail')
    assert.equal(invGmail.buyer_phone, null)
    assert.equal(invGmail.whatsapp_consent, 0)

    const rWa = await call(c1, 'post', '/invoices', {
      ...makeInvRow('INV-WA-101', { buyer: 'Cedar Buyer WA', email: 'cedarwa@example.invalid', total: '25000', due: shiftDate(today(), -4) }),
      phone: '9876543210',
      whatsapp_consent: true,
      preferred_channel: 'whatsapp',
    })
    assert.equal(rWa.status, 201, rWa.text)
    const invId1 = rWa.body.id
    const inv1 = await details(b, invId1)
    assert.equal(inv1.buyer_phone, '+919876543210')
    assert.equal(inv1.whatsapp_consent, 1)
    assert.equal(inv1.preferred_channel, 'whatsapp')

    // Upload original invoice PDF to invId1
    const docUpload = await c1.http
      .post(`/api/invoices/${invId1}/documents`)
      .set('X-CSRF-Token', c1.csrf)
      .attach(
        'file',
        await samplePDF({
          number: 'INV-WA-101',
          buyer: 'Cedar Buyer WA',
          email: 'cedarwa@example.invalid',
          issued: shiftDate(today(), -20),
          due: shiftDate(today(), -4),
          total: '25000',
        }),
        'INV-WA-101.pdf',
      )
    assert.equal(docUpload.status, 201, docUpload.text)
    // Mark uploaded doc as Original so invoice_resend & reminder attach it cleanly
    await query("UPDATE documents SET kind='Original' WHERE business_id=? AND invoice_id=?", [b, invId1])

    // Excel import with buyer_phone & communication_channel (Test #3)
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['invoice_number', 'buyer_name', 'buyer_email', 'buyer_phone', 'whatsapp_consent', 'communication_channel', 'invoice_date', 'due_date', 'invoice_total'],
        ['INV-XLS-WA1', 'Excel WA Buyer', 'exwa@example.invalid', '9123456789', 'Yes', 'Both', today(), shiftDate(today(), 5), '12000'],
      ]),
      'Invoices',
    )
    const upRes = await c1.http
      .post('/api/invoices/upload/preview')
      .set('X-CSRF-Token', c1.csrf)
      .attach('files', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'wa-buyers.xlsx')
    assert.ok([200, 201].includes(upRes.status), upRes.text)
    assert.equal(upRes.body.records.length, 1)
    assert.equal(upRes.body.records[0].phone, '+919123456789')
    assert.equal(upRes.body.records[0].whatsapp_consent, true)
    assert.equal(upRes.body.records[0].preferred_channel, 'both')

    // 3. Shared session: Workforce notification + Buyer recovery use same WhatsApp client without conflict (Test #1)
    const wRes = await call(c1, 'post', '/workforce/workers', {
      name: 'Ramesh Staff',
      mobile: '+919888877777',
      consent: true,
      monthly_salary: '15000',
    })
    assert.equal(wRes.status, 201, wRes.text)
    const wfData = await call(c1, 'get', '/workforce')
    assert.equal(wfData.status, 200)
    const workerId = wfData.body.workers.find((w) => w.name === 'Ramesh Staff').id
    const nRes = await call(c1, 'post', '/workforce/notifications', {
      title: 'Shift notice',
      template: 'meeting',
      body: 'Team meeting at 5 PM for {name}',
      ids: [workerId],
      channel: 'whatsapp_web',
      key: randomUUID(),
    })
    assert.equal(nRes.status, 201, nRes.text)
    await deliverOne(undefined, b)
    assert.equal(sentMessages.some((m) => m.chatId === '919888877777@c.us'), true)

    // 4. WhatsApp payment reminder in Manual mode + Approval -> Delivery -> ACK lifecycle (Test #7, #16, #24)
    const runMan = await call(c1, 'post', '/agent/run', { invoice_id: invId1 })
    assert.equal(runMan.status, 200, runMan.text)
    let invAfterDraft = await details(b, invId1)
    const pendingDraft = invAfterDraft.approvals.find((d) => d.state === 'Pending')
    assert.ok(pendingDraft)
    assert.equal(pendingDraft.transport, 'WhatsApp')
    assert.equal(pendingDraft.channel, 'whatsapp')
    assert.equal(pendingDraft.recipient_phone, '+919876543210')

    const appRes = await call(c1, 'post', `/approvals/${pendingDraft.id}/approve`, { version: pendingDraft.version })
    assert.equal(appRes.status, 200, appRes.text)
    assert.equal(appRes.body.state, 'Accepted')

    const sentReminder = sentMessages[sentMessages.length - 1]
    assert.equal(sentReminder.chatId, '919876543210@c.us')
    assert.equal(sentReminder.hasMedia, true)
    assert.match(sentReminder.caption || '', /https:\/\/rzp\.io\/rzp\//)

    // Confirm Submitted first, then ack progression Sent -> Delivered -> Read
    let mailOut = await one('SELECT * FROM emails WHERE business_id=? AND invoice_id=? AND direction="Outgoing" ORDER BY id DESC LIMIT 1', [b, invId1])
    assert.equal(mailOut.provider_status, 'Submitted')

    client1.emit('message_ack', { id: { _serialized: sentReminder.id } }, 1)
    await new Promise((r) => setTimeout(r, 25))
    mailOut = await one('SELECT * FROM emails WHERE id=?', [mailOut.id])
    assert.equal(mailOut.provider_status, 'Sent')

    client1.emit('message_ack', { id: { _serialized: sentReminder.id } }, 2)
    await new Promise((r) => setTimeout(r, 25))
    mailOut = await one('SELECT * FROM emails WHERE id=?', [mailOut.id])
    assert.equal(mailOut.provider_status, 'Delivered')

    client1.emit('message_ack', { id: { _serialized: sentReminder.id } }, 3)
    await new Promise((r) => setTimeout(r, 25))
    mailOut = await one('SELECT * FROM emails WHERE id=?', [mailOut.id])
    assert.equal(mailOut.provider_status, 'Read')

    // 5. Filtering & Deduplication & Isolation tests (Test #4, #5, #6, #25)
    // Unknown number ignored cleanly
    const beforeCount = (await query('SELECT id FROM emails WHERE business_id=?', [b])).length
    client1.emit('message', {
      id: { _serialized: 'in_unknown_1' },
      from: '919000000001@c.us',
      fromMe: false,
      body: 'Who is this?',
      type: 'chat',
    })
    // Group, status, and fromMe ignored cleanly
    client1.emit('message', { id: { _serialized: 'in_grp_1' }, from: '123456@g.us', fromMe: false, body: 'Group chat INV-WA-101', type: 'chat' })
    client1.emit('message', { id: { _serialized: 'in_status_1' }, from: 'status@broadcast', fromMe: false, isStatus: true, body: 'Status', type: 'chat' })
    client1.emit('message', { id: { _serialized: 'in_self_1' }, from: '919876543210@c.us', fromMe: true, body: 'Self message', type: 'chat' })
    // Worker isolated
    client1.emit('message', { id: { _serialized: 'in_worker_1' }, from: '919888877777@c.us', fromMe: false, body: 'Okay sir coming at 5 PM', type: 'chat' })
    await new Promise((r) => setTimeout(r, 50))
    const afterFilterCount = (await query('SELECT id FROM emails WHERE business_id=?', [b])).length
    assert.equal(afterFilterCount, beforeCount)

    // Cross-workspace isolation: Workspace 2 tries accessing Workspace 1 invoice/inbox -> 404
    const crossInv = await call(c2, 'get', `/invoices/${invId1}`)
    assert.equal(crossInv.status, 404)

    // 6. Enable Automatic recovery mode & test Buyer Balance Enquiry + Duplicate Dedup (Test #6, #9, #10, #19)
    const patchSetRes = await call(c1, 'patch', '/settings', {
      name: 'Workspace One WA',
      active: true,
      language: 'English',
      tone: 'Friendly',
      recovery_mode: 'automatic',
      interval_days: 1,
      max_reminders: 10,
      autopilot_paused: false,
    })
    assert.equal(patchSetRes.status, 200, patchSetRes.text)
    assert.equal(patchSetRes.body.recovery_mode, 'automatic')

    // Buyer asks balance via WhatsApp
    client1.emit('message', {
      id: { _serialized: 'in_bal_1' },
      from: '919876543210@c.us',
      fromMe: false,
      body: 'What is my pending balance amount right now?',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const balAutoReply = await waitFor(() =>
      sentMessages.find((m) => m.chatId === '919876543210@c.us' && /verified ledger.*25,000/i.test(m.content || '')),
    )
    assert.ok(balAutoReply, 'Expected automatic WhatsApp balance enquiry reply with INR 25,000')
    await new Promise((r) => setTimeout(r, 80))
    // Re-emit exact same message ID -> deduplicated cleanly!
    client1.emit('message', {
      id: { _serialized: 'in_bal_1' },
      from: '919876543210@c.us',
      fromMe: false,
      body: 'What is my pending balance amount right now?',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    await new Promise((r) => setTimeout(r, 80))

    const inBalRows = await query('SELECT * FROM emails WHERE business_id=? AND message_id=?', [b, 'wa:in_bal_1'])
    assert.equal(inBalRows.length, 1)
    assert.equal(inBalRows[0].transport, 'WhatsApp')

    // 7. Buyer asks for Original Invoice PDF resend via WhatsApp -> sends PDF attachment automatically (Test #11)
    client1.emit('message', {
      id: { _serialized: 'in_pdf_1' },
      from: '919876543210@c.us',
      fromMe: false,
      body: 'Please resend the invoice pdf copy',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const pdfReply = await waitFor(() =>
      sentMessages.find(
        (m) =>
          m.chatId === '919876543210@c.us' &&
          m.hasMedia &&
          /original copy of Invoice/i.test(m.content || ''),
      ),
    )
    if (!pdfReply) {
      const dbgApprovals = await query('SELECT id,kind,state,transport,document_id,policy_decision,policy_reason FROM approvals WHERE business_id=? AND invoice_id=?', [b, invId1])
      assert.fail('Expected automatic WhatsApp original PDF resend. sentMessages=' + JSON.stringify(sentMessages) + ' approvals=' + JSON.stringify(dbgApprovals))
    }

    // 8. Buyer asks for Razorpay payment link via WhatsApp -> sends rzp.io link automatically (Test #12)
    client1.emit('message', {
      id: { _serialized: 'in_link_1' },
      from: '919876543210@c.us',
      fromMe: false,
      body: 'Please send payment link so I can pay today',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const linkReply = await waitFor(() =>
      sentMessages.find(
        (m) =>
          m.chatId === '919876543210@c.us' &&
          /official Razorpay payment link/i.test((m.content || '') + ' ' + (m.caption || '')),
      ),
    )
    assert.ok(linkReply)

    // 9. Payment commitment via WhatsApp cancels stale drafts (Test #14, #17)
    await query(
      "INSERT INTO approvals(business_id,invoice_id,kind,address,channel,transport,subject,body,reason,balance) VALUES(?,?,'Reminder','cedarwa@example.invalid','gmail','Gmail','Stale Gmail draft','Stale body','Test cleanup','25000.00')",
      [b, invId1],
    )
    client1.emit('message', {
      id: { _serialized: 'in_commit_1' },
      from: '919876543210@c.us',
      fromMe: false,
      body: 'We will pay partial 10000 on 2026-12-20 by NEFT',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const commitSaved = await waitFor(async () => {
      const rows = await query('SELECT * FROM payment_commitments WHERE business_id=? AND invoice_id=?', [b, invId1])
      return rows.length === 1 ? rows[0] : null
    })
    if (!commitSaved) {
      const runs = await query('SELECT id,state,summary,http_status,error_code,processing_source FROM agent_runs WHERE business_id=? AND invoice_id=? ORDER BY id DESC', [b, invId1])
      const ems = await query('SELECT id,direction,processing_status,analysis,body FROM emails WHERE business_id=? AND invoice_id=? ORDER BY id DESC', [b, invId1])
      assert.fail('Commitment not saved. runs=' + JSON.stringify(runs) + ' ems=' + JSON.stringify(ems))
    }
    assert.equal(Number(commitSaved.amount), 10000)
    const staleGmail = await one("SELECT state FROM approvals WHERE business_id=? AND invoice_id=? AND transport='Gmail' AND subject='Stale Gmail draft'", [b, invId1])
    assert.equal(staleGmail.state, 'Cancelled')

    // 10. Verified Razorpay Webhook partial & full payment -> automatic WhatsApp Payment Acknowledgements + no more reminders (Test #13, #15)
    const activeLink = await one("SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? AND status='created' ORDER BY id DESC LIMIT 1", [b, invId1])
    assert.ok(activeLink)
    const linkMock = rzpState.links.get(activeLink.provider_payment_link_id)
    linkMock.status = 'paid'
    linkMock.amount_paid = 2500000
    linkMock.payments = [{ payment_id: 'pay_wa_full_1', status: 'captured', amount: 2500000, method: 'upi' }]
    rzpState.payments.set('pay_wa_full_1', {
      id: 'pay_wa_full_1',
      status: 'captured',
      amount: 2500000,
      currency: 'INR',
      method: 'upi',
      order_id: 'ord_wa_1',
      created_at: Math.floor(Date.now() / 1000),
    })
    const whBody = JSON.stringify({
      event: 'payment_link.paid',
      payload: {
        payment_link: {
          entity: linkMock,
        },
        payment: {
          entity: rzpState.payments.get('pay_wa_full_1'),
        },
      },
    })
    const whSig = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(Buffer.from(whBody, 'utf8')).digest('hex')
    const whRes = await c1.http
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', 'evt_wa_paid_' + randomUUID())
      .send(whBody)
    assert.equal(whRes.status, 200, whRes.text)
    assert.equal(whRes.body.processed, true, JSON.stringify(whRes.body))

    const invSettled = await details(b, invId1)
    assert.equal(invSettled.financial, 'Paid')
    assert.equal(invSettled.outstanding, '0.00')
    const ackMsg = await waitFor(() =>
      sentMessages.find((m) => m.chatId === '919876543210@c.us' && /settled in full|INR 0/i.test(m.content || '')),
    )
    assert.ok(ackMsg, 'Expected automatic WhatsApp full payment acknowledgement after Razorpay settlement')

    // 11. Multi-invoice ambiguity resolution without guessing, and explicit invoice number match (Test #8)
    const rM1 = await call(c1, 'post', '/invoices', {
      ...makeInvRow('INV-AMB-01', { buyer: 'Dual Buyer WA', email: 'dual@example.invalid', total: '8000', due: shiftDate(today(), -2) }),
      phone: '+919777766666',
      whatsapp_consent: true,
      preferred_channel: 'whatsapp',
    })
    const rM2 = await call(c1, 'post', '/invoices', {
      ...makeInvRow('INV-AMB-02', { buyer: 'Dual Buyer WA', email: 'dual@example.invalid', total: '9000', due: shiftDate(today(), -2) }),
      phone: '+919777766666',
      whatsapp_consent: true,
      preferred_channel: 'whatsapp',
    })
    assert.equal(rM1.status, 201)
    assert.equal(rM2.status, 201)

    // Ambiguous WhatsApp message without number -> creates Clarification tasks instead of guessing
    client1.emit('message', {
      id: { _serialized: 'in_amb_1' },
      from: '919777766666@c.us',
      fromMe: false,
      body: 'What is my balance?',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const ambTasks = await waitFor(async () => {
      const rows = await query("SELECT * FROM followup_tasks WHERE business_id=? AND invoice_id IN (?,?) AND kind='Clarification' AND state='Pending'", [b, rM1.body.id, rM2.body.id])
      return rows.length === 2 ? rows : null
    })
    assert.ok(ambTasks)

    // Message naming INV-AMB-02 specifically routes ONLY to INV-AMB-02
    client1.emit('message', {
      id: { _serialized: 'in_amb_2' },
      from: '919777766666@c.us',
      fromMe: false,
      body: 'Please share balance for INV-AMB-02',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const amb2Out = await waitFor(() =>
      sentMessages.find((m) => m.chatId === '919777766666@c.us' && /INV-AMB-02/.test(m.content || '') && /9,000(\.00)?/.test(m.content || '')),
    )
    assert.ok(amb2Out, 'Expected exact match for INV-AMB-02')

    // 12. Dispute detection via WhatsApp pauses routine reminders (Test #18)
    client1.emit('message', {
      id: { _serialized: 'in_disp_1' },
      from: '919777766666@c.us',
      fromMe: false,
      body: 'Goods arrived damaged for INV-AMB-01 so we dispute the bill',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const amb1AfterDisp = await waitFor(async () => {
      const det = await details(b, rM1.body.id)
      return det.disputed ? det : null
    })
    assert.ok(amb1AfterDisp)

    // 13. Manual composer send via WhatsApp & Unified Inbox filter fields (Test #20, #21)
    const manualWaSend = await call(c1, 'post', `/inbox/${rM2.body.id}/send`, {
      channel: 'whatsapp',
      subject: 'Manual follow-up',
      body: 'Quick check-in on INV-AMB-02 from manual WhatsApp composer.',
      attachOriginal: false,
      includePaymentLink: true,
    })
    assert.equal(manualWaSend.status, 201, manualWaSend.text)
    const inboxRows = await call(c1, 'get', '/inbox')
    assert.equal(inboxRows.status, 200)
    const rowAmb2 = inboxRows.body.find((r) => r.id === rM2.body.id)
    assert.ok(rowAmb2.whatsapp_count >= 1)

    // 14. Opt-out stops automated WhatsApp sends & cancels pending WhatsApp drafts (Test #22)
    client1.emit('message', {
      id: { _serialized: 'in_optout_1' },
      from: '919777766666@c.us',
      fromMe: false,
      body: 'Stop WhatsApp messages for INV-AMB-02 please',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    await new Promise((r) => setTimeout(r, 80))
    const amb2Opted = await details(b, rM2.body.id)
    assert.equal(amb2Opted.whatsapp_consent, 0)
    assert.equal(amb2Opted.preferred_channel, 'gmail')

    // 15. Disconnected WhatsApp holds WhatsApp-only reminders for approval without silently switching to Gmail (Test #23)
    const rHold = await call(c1, 'post', '/invoices', {
      ...makeInvRow('INV-HOLD-01', { buyer: 'Hold WA Co', email: 'hold@example.invalid', total: '7500', due: shiftDate(today(), -3) }),
      phone: '+919666655555',
      whatsapp_consent: true,
      preferred_channel: 'whatsapp',
    })
    assert.equal(rHold.status, 201)
    client1.emit('disconnected', 'TEMP_SOCKET_DROP')
    await new Promise((r) => setTimeout(r, 30))
    assert.equal((await getSessionStatus(b)).connected, false)
    const holdRun = await call(c1, 'post', '/agent/run', { invoice_id: rHold.body.id })
    assert.equal(holdRun.status, 200, holdRun.text)
    const holdInv = await details(b, rHold.body.id)
    const holdDraft = holdInv.approvals.find((d) => d.state === 'Pending')
    assert.ok(holdDraft)
    assert.equal(holdDraft.transport, 'WhatsApp')
    assert.equal(holdDraft.policy_decision, 'require_approval')
    assert.match(holdDraft.policy_reason || '', /WhatsApp Web session is (?:not connected|disconnected)/i)

    // 16. Evidence PDF contains buyer WhatsApp info + WhatsApp conversation records + delivery statuses (Test #24)
    const evRes = await c1.http
      .get(`/api/invoices/${invId1}/evidence`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = []
        res.on('data', (ch) => chunks.push(ch))
        res.on('end', () => cb(null, Buffer.concat(chunks)))
      })
    assert.equal(evRes.status, 200)
    const parser = new PDFParse({ data: new Uint8Array(evRes.body) })
    const pdfParsed = await parser.getText().finally(() => parser.destroy?.())
    assert.match(pdfParsed.text, /\+919876543210/)
    assert.match(pdfParsed.text, /Outgoing \/ WhatsApp/)
    assert.match(pdfParsed.text, /\[Read\]/)
    assert.match(pdfParsed.text, /Incoming \/ WhatsApp/)

    // 17. Update buyer communication preferences endpoint (Test #3b)
    const prefRes = await call(c1, 'patch', `/invoices/${rPlain.body.id}/preferences`, {
      phone: '9555544444',
      whatsapp_consent: true,
      preferred_channel: 'both',
    })
    assert.equal(prefRes.status, 200, prefRes.text)
    const updatedPlain = await details(b, rPlain.body.id)
    assert.equal(updatedPlain.buyer_phone, '+919555544444')
    assert.equal(updatedPlain.preferred_channel, 'both')

    // 18. Regression: exact failing @lid ID, lock release after exception, concurrent duplicate, unresolved @lid rejection & diagnostics
    await assert.rejects(
      exclusive('duespilot:wa-in:' + b + ':false_134347365552361@lid_EXC_TEST', async () => {
        throw new Error('Simulated lock body failure')
      }),
      /Simulated lock body failure/,
    )
    const reacquired = await exclusive('duespilot:wa-in:' + b + ':false_134347365552361@lid_EXC_TEST', async () => 'released_cleanly')
    assert.equal(reacquired, 'released_cleanly')

    // Reconnect client after prior disconnect test -> listener works after restart/reconnect without duplicate dispatch
    const rConn2 = await call(c1, 'post', '/workforce/whatsapp/connect', {})
    assert.equal(rConn2.status, 200)
    const client2 = waClients.get(b)
    await waitFor(async () => (await getSessionStatus(b)).connected)

    // Unresolved @lid sender ignored safely without guessing LID digits, diagnostic recorded
    client2.emit('message', {
      id: { _serialized: 'false_999888777666@lid_UNRESOLVED_XYZ' },
      from: '999888777666@lid',
      fromMe: false,
      body: 'Secret unresolved message',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    await new Promise((r) => setTimeout(r, 80))
    const diagUnresolved = await getSessionStatus(b)
    assert.match(diagUnresolved.diagnostics.lastIncomingError, /@lid contact could not be resolved/i)
    assert.equal((await query("SELECT id FROM emails WHERE business_id=? AND message_id LIKE '%UNRESOLVED_XYZ%'", [b])).length, 0)

    // Exact failing @lid message ID concurrent duplicate -> processed once, raw message_id preserved, zero lock-length errors
    const exactLidMsgId = 'false_134347365552361@lid_ACE03A729884B824F47AEBE43192C95D'
    client2.emit('message', {
      id: { _serialized: exactLidMsgId },
      from: '134347365552361@lid',
      fromMe: false,
      body: 'What is my balance please?',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    client2.emit('message', {
      id: { _serialized: exactLidMsgId },
      from: '134347365552361@lid',
      fromMe: false,
      body: 'What is my balance please?',
      type: 'chat',
      timestamp: Math.floor(Date.now() / 1000),
    })
    const lidReply = await waitFor(() =>
      sentMessages.find((m) => m.chatId === '919555544444@c.us' && /verified ledger/i.test(m.content || '')),
    )
    assert.ok(lidReply, 'Expected resolved @lid buyer balance enquiry reply')
    const persistedLidEmails = await query('SELECT id FROM emails WHERE business_id=? AND message_id=?', [
      b,
      'wa:' + exactLidMsgId,
    ])
    assert.equal(persistedLidEmails.length, 1)
    const diagOk = await getSessionStatus(b)
    assert.equal(diagOk.diagnostics.listenerActive, true)
    assert.ok(diagOk.diagnostics.lastProcessedAt)
    assert.equal(diagOk.diagnostics.incomingFailures, 0)
  } finally {
    setWhatsAppWebFactory(null)
    setAiClientFactory(null)
    setRazorpayClientFactory(null)
    Object.assign(env, savedEnv)
    for (const uid of userIds) {
      await query('DELETE FROM users WHERE id=?', [uid]).catch(() => {})
    }
    await pool.end()
  }
})
