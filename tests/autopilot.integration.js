import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { createApp } from '../backend/server.js'
import { env, query, one, tx, pool } from '../backend/db.js'
import { setAiClientFactory } from '../backend/ai.js'
import { setRazorpayClientFactory, reconcilePendingPayments } from '../backend/razorpay.js'
import { persistIncoming, approve } from '../backend/mail.js'
import { runAgent, processAiRetryQueue } from '../backend/agent.js'
import { evaluateCommunicationPolicy } from '../backend/policy.js'
import { details, settings as loadSettings } from '../backend/ledger.js'
import { samplePDF, sampleRow } from './fixtures.js'
import { today, shiftDate } from '../backend/domain.js'

if (!/_(qa|test)$/.test(process.env.DB_NAME || '')) {
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
}

const app = createApp()
const newClient = () => ({ http: request.agent(app), csrf: '' })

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
    name: 'Autopilot QA',
    business: businessName,
    email: randomUUID() + '@example.invalid',
    password: 'StrongPassword99!',
    confirm: 'StrongPassword99!',
  })
  assert.equal(r.status, 201, r.text)
  return { userId: r.body.user.id, b: r.body.user.business_id }
}

test('Hybrid AI Engine, Token Optimization, Manual/Automatic Autopilot, and Safety Controls', async (t) => {
  const savedEnv = { ...env }
  const c = newClient()
  let userId = null
  let b = null

  const aiCalls = []
  let aiBehavior = { mode: 'ok' }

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
          yield {
            name: 'models/gemini-3.6-flash',
            displayName: 'Gemini 3.6 Flash',
            supportedActions: ['generateContent', 'countTokens'],
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
          }
        })()
      },
      async generateContent({ model, contents }) {
        aiCalls.push({ model, chars: JSON.stringify(contents).length })
        if (aiBehavior.mode === '503_on_primary' && model === 'gemini-3.5-flash-lite') {
          const e = new Error(JSON.stringify({ error: { code: 503, message: 'High demand', status: 'UNAVAILABLE' } }))
          e.status = 503
          throw e
        }
        if (aiBehavior.mode === '429') {
          const e = new Error(JSON.stringify({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }))
          e.status = 429
          throw e
        }
        if (aiBehavior.mode === '400') {
          const e = new Error(JSON.stringify({ error: { code: 400, message: 'unexpected model name format', status: 'INVALID_ARGUMENT' } }))
          e.status = 400
          throw e
        }
        const txt = JSON.stringify(contents)
        if (/dispute|wrong|gst/i.test(txt)) {
          return {
            functionCalls: [
              {
                name: 'create_dispute_review',
                id: 'call_disp_1',
                args: { reason: 'Buyer disputed GST tax calculation.' },
              },
            ],
            candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'create_dispute_review', args: { reason: 'Buyer disputed GST tax calculation.' } } }] } }],
            usageMetadata: { promptTokenCount: 1650, candidatesTokenCount: 38 },
          }
        }
        if (/do not want a payment link|not paid|negotiate|clarif/i.test(txt)) {
          return {
            functionCalls: [
              {
                name: 'create_clarification_task',
                id: 'call_clar_1',
                args: { reason: 'Buyer declined online link or sent non-committal reply.' },
              },
            ],
            candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'create_clarification_task', args: { reason: 'Buyer declined online link or sent non-committal reply.' } } }] } }],
            usageMetadata: { promptTokenCount: 1520, candidatesTokenCount: 32 },
          }
        }
        return {
          text: 'OK',
          functionCalls: [],
          usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 2 },
        }
      },
    },
  }))

  const rzpLinks = new Map()
  const rzpPays = new Map()
  let linkSeq = 1
  setRazorpayClientFactory(() => ({
    paymentLink: {
      async all() {
        return { payment_links: [...rzpLinks.values()] }
      },
      async create(p) {
        const id = 'plink_ap_' + linkSeq++
        const obj = {
          id,
          reference_id: p.reference_id,
          short_url: 'https://rzp.io/rzp/' + id,
          amount: p.amount,
          amount_paid: 0,
          currency: 'INR',
          accept_partial: Boolean(p.accept_partial),
          status: 'created',
          callback_url: p.callback_url,
          expire_by: p.expire_by,
          payments: [],
        }
        rzpLinks.set(id, obj)
        return obj
      },
      async fetch(id) {
        return rzpLinks.get(id)
      },
      async cancel(id) {
        const cur = rzpLinks.get(id)
        if (cur) cur.status = 'cancelled'
        return cur
      },
    },
    payments: {
      async fetch(id) {
        return rzpPays.get(id)
      },
    },
  }))

  try {
    ;({ userId, b } = await signup(c, 'Autopilot Digital'))
    env.GEMINI_API_KEY = 'AIzaTestFakeKeyForUnitSuite123456'
    env.GEMINI_MODEL = 'gemini-3.5-flash-lite'
    env.GEMINI_FALLBACK_MODEL = 'gemini-3.6-flash'
    env.LIVE_EMAIL_ENABLED = 'true'
    env.EMAIL_USER = 'ap-sender@gmail.com'
    env.EMAIL_APP_PASSWORD = 'ap-password-123'
    env.RAZORPAY_ENABLED = 'true'
    env.RAZORPAY_MODE = 'test'
    env.RAZORPAY_WORKSPACE_ID = String(b)
    env.RAZORPAY_KEY_ID = 'rzp_test_autopilot12345'
    env.RAZORPAY_KEY_SECRET = 'autopilot_rzp_secret_12345'
    env.RAZORPAY_WEBHOOK_ENABLED = 'false'
    env.RAZORPAY_POLLING_ENABLED = 'true'
    await query('UPDATE businesses SET mailbox=? WHERE id=?', ['ap-sender@gmail.com', b])

    const pdfUp = await c.http
      .post('/api/invoices/extract')
      .set('X-CSRF-Token', c.csrf)
      .attach('file', await samplePDF('AP-100'), 'AP-100.pdf')
    const docId = pdfUp.body.document_id

    const invRes = await call(c, 'post', '/invoices', {
      ...sampleRow(0),
      buyer: 'Cedar Homeware (Demo)',
      number: 'AP-100',
      total: '30000.00',
      opening_paid: '0.00',
      issued: shiftDate(today(), -20),
      due: shiftDate(today(), -5),
      document_id: docId,
      is_test: true,
    })
    assert.equal(invRes.status, 201)
    const invId = invRes.body.id

    await t.test('AI connection test, HTTP 503 fallback, HTTP 400 permanent halt, and HTTP 429 retry queue', async () => {
      aiCalls.length = 0
      const testRes = await call(c, 'post', '/settings/ai/test', {})
      assert.equal(testRes.status, 200)
      assert.equal(testRes.body.ok, true)
      assert.equal(testRes.body.modelUsed, 'gemini-3.5-flash-lite')

      // Primary hits 503 -> falls back cleanly once to gemini-3.6-flash
      aiBehavior.mode = '503_on_primary'
      const fallbackTest = await call(c, 'post', '/settings/ai/test', {})
      assert.equal(fallbackTest.body.ok, true)
      assert.equal(fallbackTest.body.modelUsed, 'gemini-3.6-flash')

      // Permanent HTTP 400 sets ai_needs_attention=1 and stops retries without losing incoming mail
      aiBehavior.mode = '400'
      const msgBad = await tx((db) =>
        persistIncoming(db, b, invId, {
          address: sampleRow(0).email,
          subject: 'Re: AP-100',
          body: 'Can we negotiate a slight discount and split over next month?',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      await assert.rejects(runAgent(b, invId, 'Reply', msgBad), /HTTP 400/i)
      const aiView400 = (await call(c, 'get', '/settings/ai')).body
      assert.equal(aiView400.needsAttention, true)
      const email400 = await one('SELECT analysis,processing_status FROM emails WHERE id=?', [msgBad])
      assert.equal(email400.analysis, 'Review')
      assert.equal(email400.processing_status, 'Owner review required')

      // Reset attention via ok test; verify HTTP 429 schedules retry in ai_jobs cleanly
      aiBehavior.mode = 'ok'
      await call(c, 'post', '/settings/ai/test', {})
      aiBehavior.mode = '429'
      const msg429 = await tx((db) =>
        persistIncoming(db, b, invId, {
          address: sampleRow(0).email,
          subject: 'Re: AP-100',
          body: 'I do not want a payment link right now, please wait until next week.',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      await assert.rejects(runAgent(b, invId, 'Reply', msg429), /HTTP 429/i)
      const email429 = await one('SELECT processing_status FROM emails WHERE id=?', [msg429])
      assert.equal(email429.processing_status, 'Retry scheduled')
      const job429 = await one('SELECT status FROM ai_jobs WHERE business_id=? AND email_id=?', [b, msg429])
      assert.equal(job429.status, 'Retry scheduled')

      // When provider recovers, manual/queue retry completes job!
      aiBehavior.mode = 'ok'
      await query("UPDATE ai_jobs SET next_retry_at=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 10 SECOND) WHERE email_id=?", [msg429])
      const retried = await processAiRetryQueue(b)
      assert.equal(retried.processed, 1)
      const email429Done = await one('SELECT analysis,processing_status,processing_source FROM emails WHERE id=?', [msg429])
      assert.equal(email429Done.analysis, 'Done')
      assert.equal(email429Done.processing_status, 'Processed')
      assert.equal(email429Done.processing_source, 'AI')
    })

    await t.test('Hybrid deterministic fast-paths use 0 Gemini calls while negative/dispute replies still invoke Gemini', async () => {
      aiCalls.length = 0
      // A: Explicit PDF resend -> 0 Gemini calls
      const mResend = await tx((db) =>
        persistIncoming(db, b, invId, {
          address: sampleRow(0).email,
          subject: 'Re: AP-100',
          body: 'Please resend the invoice PDF.\n\nOn Mon, Dec 7, 2026 wrote:\n> Huge quoted history line 1\n> Huge quoted history line 2',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      const rResend = await runAgent(b, invId, 'Reply', mResend)
      assert.equal(rResend.processingSource, 'Deterministic')
      assert.equal(aiCalls.length, 0)

      // Cancel manual draft before next deterministic test
      const d1 = await one("SELECT id,version FROM approvals WHERE invoice_id=? AND state='Pending' ORDER BY id DESC LIMIT 1", [invId])
      await call(c, 'post', `/approvals/${d1.id}/reject`, { version: d1.version })

      // B: Explicit payment link request -> 0 Gemini calls
      const mLink = await tx((db) =>
        persistIncoming(db, b, invId, {
          address: sampleRow(0).email,
          subject: 'Re: AP-100',
          body: 'Okay please send me the payment link, I want to pay now.',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      const rLink = await runAgent(b, invId, 'Reply', mLink)
      assert.equal(rLink.processingSource, 'Deterministic')
      assert.equal(aiCalls.length, 0)
      const d2 = await one("SELECT id,kind,body,version FROM approvals WHERE invoice_id=? AND state='Pending' ORDER BY id DESC LIMIT 1", [invId])
      assert.equal(d2.kind, 'PaymentLink')
      assert.match(d2.body, /https:\/\/rzp\.io\/rzp\//)

      // D & E: Negative phrase "I do not want a payment link" & dispute MUST invoke Gemini (never false deterministic match)
      const mNeg = await tx((db) =>
        persistIncoming(db, b, invId, {
          address: sampleRow(0).email,
          subject: 'Re: AP-100',
          body: 'I do not want a payment link and I have not paid because the GST tax rate is wrong on line 2 (dispute).',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      const rNeg = await runAgent(b, invId, 'Reply', mNeg)
      assert.equal(rNeg.processingSource, 'AI')
      assert.equal(aiCalls.length, 1)
      assert.ok(aiCalls[0].chars < 6500, `Expected compact context (<6500 chars), got ${aiCalls[0].chars}`)

      // G: Viewing invoice details repeatedly triggers 0 AI calls
      const callsBefore = aiCalls.length
      await call(c, 'get', `/invoices/${invId}`)
      await call(c, 'get', `/invoices/${invId}`)
      assert.equal(aiCalls.length, callsBefore)
    })

    await t.test('Manual mode vs Automatic Autopilot safe mode switching, per-invoice override, and loop safety guards', async () => {
      // Create a fresh unpaid test invoice without dispute
      const inv2Res = await call(c, 'post', '/invoices', {
        ...sampleRow(1),
        buyer: 'Cedar Homeware (Demo)',
        number: 'AP-200',
        total: '20000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -15),
        due: shiftDate(today(), -3),
        document_id: (
          await c.http
            .post('/api/invoices/extract')
            .set('X-CSRF-Token', c.csrf)
            .attach('file', await samplePDF('AP-200'), 'AP-200.pdf')
        ).body.document_id,
        is_test: true,
      })
      const inv2Id = inv2Res.body.id

      // 1. In default Manual mode, deterministic action leaves Pending draft (never sent automatically)
      const prePendingMsg = await tx((db) =>
        persistIncoming(db, b, inv2Id, {
          address: sampleRow(1).email,
          subject: 'Re: AP-200',
          body: 'Please resend invoice PDF copy.',
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      await runAgent(b, inv2Id, 'Reply', prePendingMsg)
      const preDraft = await one("SELECT * FROM approvals WHERE invoice_id=? AND state='Pending' ORDER BY id DESC LIMIT 1", [inv2Id])
      assert.equal(preDraft.delivery_mode, 'Manual')
      assert.equal(preDraft.state, 'Pending')

      // 2. Switching to Automatic mode MUST NOT auto-send pre-existing pending drafts!
      const swAuto = await call(c, 'post', '/settings/autopilot', { recovery_mode: 'automatic', autopilot_paused: false })
      assert.equal(swAuto.status, 200)
      assert.equal(swAuto.body.recovery_mode, 'automatic')
      const preDraftStillPending = await one('SELECT state FROM approvals WHERE id=?', [preDraft.id])
      assert.equal(preDraftStillPending.state, 'Pending')
      // Approve preDraft manually to clear pending state cleanly
      await call(c, 'post', `/approvals/${preDraft.id}/reject`, { version: preDraft.version })

      // 3. Test policy evaluation directly for sensitive content & per-invoice manual override & autopilot pause
      const inv2Loaded = await details(b, inv2Id)
      const bizS = await loadSettings(b)
      const autoPolicy = await evaluateCommunicationPolicy({
        businessId: b,
        settings: bizS,
        invoice: inv2Loaded,
        kind: 'Reminder',
        subject: 'Payment Reminder',
        body: 'Please clear INR 20,000.',
        recipient: inv2Loaded.email,
      })
      assert.equal(autoPolicy.decision, 'auto_send')

      const sensitivePolicy = await evaluateCommunicationPolicy({
        businessId: b,
        settings: bizS,
        invoice: inv2Loaded,
        kind: 'Clarification',
        subject: 'Legal Notice',
        body: 'We will send a legal notice if unpaid, or reduce the amount by 50%.',
        recipient: inv2Loaded.email,
      })
      assert.equal(sensitivePolicy.decision, 'require_approval')

      const badRecipientPolicy = await evaluateCommunicationPolicy({
        businessId: b,
        settings: bizS,
        invoice: inv2Loaded,
        kind: 'Reminder',
        subject: 'Reminder',
        body: 'Hello',
        recipient: 'hacker@unauthorized.invalid',
      })
      assert.equal(badRecipientPolicy.decision, 'block')

      // Per-invoice manual override blocks automatic sending on that invoice even when workspace is Automatic
      await call(c, 'patch', `/invoices/${inv2Id}/recovery-mode`, { mode: 'manual' })
      const inv2Manual = await details(b, inv2Id)
      const overridePolicy = await evaluateCommunicationPolicy({
        businessId: b,
        settings: bizS,
        invoice: inv2Manual,
        kind: 'Reminder',
        subject: 'Reminder',
        body: 'Please pay.',
        recipient: inv2Manual.email,
      })
      assert.equal(overridePolicy.decision, 'require_approval')
      assert.equal(overridePolicy.reason.includes('override'), true)

      // Restore inherit, pause Autopilot globally -> immediately switches effective mode to manual
      await call(c, 'patch', `/invoices/${inv2Id}/recovery-mode`, { mode: 'inherit' })
      await call(c, 'post', '/settings/autopilot', { autopilot_paused: true })
      const pausedS = await loadSettings(b)
      const pausedPolicy = await evaluateCommunicationPolicy({
        businessId: b,
        settings: pausedS,
        invoice: inv2Manual,
        kind: 'Reminder',
        subject: 'Reminder',
        body: 'Please pay.',
        recipient: inv2Manual.email,
      })
      assert.equal(pausedPolicy.decision, 'require_approval')
      await call(c, 'post', '/settings/autopilot', { autopilot_paused: false })

      // 4. Loop prevention: OOO / Auto-Submitted / bounce & closing thank-you after settlement are ignored with zero replies!
      const mOoo = await tx((db) =>
        persistIncoming(db, b, inv2Id, {
          address: sampleRow(1).email,
          subject: 'Automatic reply: Out of office',
          body: 'I am away until next Monday.',
          headers: { 'Auto-Submitted': 'auto-replied' },
          messageId: randomUUID(),
          transport: 'Gmail',
        }),
      )
      const rowOoo = await one('SELECT analysis,processing_status,processing_source FROM emails WHERE id=?', [mOoo])
      assert.equal(rowOoo.analysis, 'Done')
      assert.equal(rowOoo.processing_source, 'Policy')

      // 5. Verified Razorpay full payment settles inv2Id deterministically with 0 Gemini calls and produces full_payment_ack!
      aiCalls.length = 0
      const link2 = (await call(c, 'post', `/invoices/${inv2Id}/payment-link`, {})).body.link
      const p2Id = 'pay_ap_full_1'
      rzpPays.set(p2Id, {
        id: p2Id,
        status: 'captured',
        amount: 2000000,
        currency: 'INR',
        method: 'upi',
        order_id: 'order_ap_2',
        created_at: Math.floor(Date.now() / 1000),
      })
      const remLink2 = rzpLinks.get(link2.provider_payment_link_id)
      remLink2.status = 'paid'
      remLink2.amount_paid = 2000000
      remLink2.payments = [{ payment_id: p2Id, status: 'captured', amount: 2000000, method: 'upi' }]
      await reconcilePendingPayments(b)
      await new Promise((r) => setTimeout(r, 150))

      assert.equal(aiCalls.length, 0)
      const inv2Settled = (await call(c, 'get', `/invoices/${inv2Id}`)).body
      assert.equal(inv2Settled.financial, 'Paid')
      assert.equal(inv2Settled.outstanding, '0.00')
      const ackRec = inv2Settled.approvals.find((a) => a.kind === 'Acknowledgement')
      assert.ok(ackRec)
      assert.equal(ackRec.processing_source, 'Deterministic')
    })
  } finally {
    setAiClientFactory(null)
    setRazorpayClientFactory(null)
    Object.assign(env, savedEnv)
    if (userId) await query('DELETE FROM users WHERE id=?', [userId]).catch(() => {})
    await pool.end()
  }
})
