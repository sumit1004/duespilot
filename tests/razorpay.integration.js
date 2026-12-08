import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import request from 'supertest'
import { PDFParse } from 'pdf-parse'
import { createApp } from '../backend/server.js'
import { query, one, pool, env, tx } from '../backend/db.js'
import { sampleRow } from './fixtures.js'
import { executeTool } from '../backend/agent.js'
import { approve } from '../backend/mail.js'
import {
  setRazorpayClientFactory,
  reconcilePendingPayments,
  registerSettlementListener,
  processPendingPaymentAi,
} from '../backend/razorpay.js'
import { today, shiftDate } from '../backend/domain.js'

if (!/_(qa|test)$/.test(process.env.DB_NAME || '')) {
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
}

const app = createApp()
const owners = []
const newClient = () => ({ http: request.agent(app), csrf: '' })

async function call(c, method, url, v) {
  let req = c.http[method]('/api' + url).set('X-CSRF-Token', c.csrf)
  if (v) req = req.send(v)
  const r = await req
  if (r.body?.csrf) c.csrf = r.body.csrf
  return r
}

async function signup(c, name = 'Razorpay QA Biz') {
  await call(c, 'get', '/auth/me')
  const data = {
    name: 'QA Owner',
    business: name,
    email: randomUUID() + '@example.invalid',
    password: 'Correct028465',
    confirm: 'Correct028465',
  }
  const result = await call(c, 'post', '/auth/signup', data)
  assert.equal(result.status, 201, result.text)
  owners.push(result.body.user.id)
  return { data, b: result.body.user.business_id }
}

function signWebhook(bodyString, secret) {
  return createHmac('sha256', secret).update(Buffer.from(bodyString, 'utf8')).digest('hex')
}

function signCallback(params, keySecret) {
  const payload = `${params.razorpay_payment_link_id}|${params.razorpay_payment_link_reference_id}|${params.razorpay_payment_link_status}|${params.razorpay_payment_id}`
  return createHmac('sha256', keySecret).update(payload).digest('hex')
}

test('Razorpay end-to-end payment links, webhooks, refunds, disputes, mail, and agent workflows', async (t) => {
  const savedEnv = {
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    LIVE_EMAIL_ENABLED: env.LIVE_EMAIL_ENABLED,
    EMAIL_USER: env.EMAIL_USER,
    EMAIL_APP_PASSWORD: env.EMAIL_APP_PASSWORD,
    RAZORPAY_ENABLED: env.RAZORPAY_ENABLED,
    RAZORPAY_MODE: env.RAZORPAY_MODE,
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_ENABLED: env.RAZORPAY_WEBHOOK_ENABLED,
    RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_POLLING_ENABLED: env.RAZORPAY_POLLING_ENABLED,
    RAZORPAY_RECONCILIATION_INTERVAL_SECONDS: env.RAZORPAY_RECONCILIATION_INTERVAL_SECONDS,
    RAZORPAY_WORKSPACE_ID: env.RAZORPAY_WORKSPACE_ID,
    RAZORPAY_EXPECTED_ACCOUNT_ID: env.RAZORPAY_EXPECTED_ACCOUNT_ID,
    PUBLIC_BASE_URL: env.PUBLIC_BASE_URL,
  }

  const state = {
    failList: false,
    failNextCreate: false,
    timeoutAfterCreate: false,
    links: new Map(),
    payments: new Map(),
    refundsByPayment: new Map(),
    refunds: new Map(),
    disputes: new Map(),
    createCalls: 0,
    cancelCalls: 0,
    seq: 1,
    maxLinkAmountPaise: 0,
  }

  setRazorpayClientFactory(() => ({
    paymentLink: {
      async all(params = {}) {
        if (state.failList) throw new Error('Razorpay HTTP 401: invalid secret ' + env.RAZORPAY_KEY_SECRET)
        const all = [...state.links.values()]
        const filtered = params.reference_id
          ? all.filter((l) => l.reference_id === params.reference_id)
          : all
        return { payment_links: filtered.slice(0, params.count || 10) }
      },
      async create(payload) {
        state.createCalls++
        if (state.failNextCreate) {
          state.failNextCreate = false
          throw new Error('ECONNRESET while connecting')
        }
        if (state.maxLinkAmountPaise && payload.amount > state.maxLinkAmountPaise) {
          const err = new Error('amount exceeds maximum amount allowed.')
          err.statusCode = 400
          err.error = { code: 'BAD_REQUEST_ERROR', description: 'amount exceeds maximum amount allowed.' }
          throw err
        }
        const id = `plink_qa_${state.seq++}`
        const plink = {
          id,
          short_url: `https://rzp.io/i/${id}`,
          amount: payload.amount,
          amount_paid: 0,
          currency: payload.currency,
          accept_partial: Boolean(payload.accept_partial),
          reference_id: payload.reference_id,
          status: 'created',
          expire_by: payload.expire_by,
          callback_url: payload.callback_url || null,
          notes: payload.notes,
          payments: null,
        }
        state.links.set(id, plink)
        if (state.timeoutAfterCreate) {
          state.timeoutAfterCreate = false
          throw new Error('ETIMEDOUT waiting for Razorpay response')
        }
        return plink
      },
      async fetch(id) {
        const l = state.links.get(id)
        if (!l) throw Object.assign(new Error('Link not found'), { statusCode: 404 })
        return { ...l }
      },
      async cancel(id) {
        const l = state.links.get(id)
        if (!l) throw new Error('Link not found')
        if (l.status !== 'created') throw new Error('Cannot cancel non-created payment link')
        state.cancelCalls++
        l.status = 'cancelled'
        l.cancelled_at = Math.floor(Date.now() / 1000)
        return { ...l }
      },
    },
    payments: {
      async fetch(id) {
        const p = state.payments.get(id)
        if (!p) throw new Error('Payment not found: ' + id)
        return { ...p }
      },
      async fetchMultipleRefund(payId) {
        return { entity: 'collection', count: (state.refundsByPayment.get(payId) || []).length, items: state.refundsByPayment.get(payId) || [] }
      },
      async fetchRefund(payId, refundId) {
        return state.refunds.get(refundId)
      },
    },
    refunds: {
      async fetch(refundId) {
        return state.refunds.get(refundId)
      },
    },
    disputes: {
      async fetch(disputeId) {
        return state.disputes.get(disputeId)
      },
    },
  }))

  const cAuth = newClient()
  const cOther = newClient()
  let bAuth, bOther, inv1Id, inv2Id, inv3Id

  try {
    env.GEMINI_API_KEY = ''
    env.LIVE_EMAIL_ENABLED = 'true'
    env.EMAIL_USER = 'sender@gmail.com'
    env.EMAIL_APP_PASSWORD = 'app-password-placeholder'

    const s1 = await signup(cAuth, 'tarq digital QA')
    const s2 = await signup(cOther, 'Other Workspace QA')
    bAuth = s1.b
    bOther = s2.b
    await query('UPDATE businesses SET mailbox=? WHERE id=?', ['sender@gmail.com', bAuth])

    env.RAZORPAY_ENABLED = 'false'
    env.RAZORPAY_MODE = 'test'
    env.RAZORPAY_KEY_ID = ''
    env.RAZORPAY_KEY_SECRET = ''
    env.RAZORPAY_WEBHOOK_ENABLED = 'true'
    env.RAZORPAY_WEBHOOK_SECRET = ''
    env.RAZORPAY_POLLING_ENABLED = 'true'
    env.RAZORPAY_RECONCILIATION_INTERVAL_SECONDS = '15'
    env.RAZORPAY_WORKSPACE_ID = String(bAuth)
    env.RAZORPAY_EXPECTED_ACCOUNT_ID = 'acc_qa_primary'
    env.PUBLIC_BASE_URL = 'https://billing.example.test'

    await t.test('status progression and strict workspace authorization isolation', async () => {
      const sNotCfg = await call(cAuth, 'get', '/settings/payments')
      assert.equal(sNotCfg.status, 200)
      assert.equal(sNotCfg.body.status, 'Not configured')
      assert.equal(sNotCfg.body.authorized, true)

      const sUnauth = await call(cOther, 'get', '/settings/payments')
      assert.equal(sUnauth.status, 200)
      assert.equal(sUnauth.body.authorized, false)
      assert.equal(sUnauth.body.status, 'Payment gateway not connected')
      assert.equal(sUnauth.body.webhookUrl, '')

      assert.equal((await call(cOther, 'post', '/settings/payments/test-connection', {})).status, 403)

      env.RAZORPAY_ENABLED = 'true'
      env.RAZORPAY_KEY_ID = 'rzp_test_qaKey12345678'
      env.RAZORPAY_KEY_SECRET = 'secret_qa_key_xyz987'
      const sInc = await call(cAuth, 'get', '/settings/payments')
      assert.equal(sInc.body.status, 'Configuration incomplete')

      env.RAZORPAY_WEBHOOK_SECRET = 'whsec_qa_secret_456'
      state.failList = true
      const failedTest = await call(cAuth, 'post', '/settings/payments/test-connection', {})
      assert.equal(failedTest.status, 200)
      assert.equal(failedTest.body.ok, false)
      assert.equal(failedTest.body.settings.status, 'Connection error')
      assert.equal(failedTest.body.error.includes('secret_qa_key_xyz987'), false)

      state.failList = false
      await call(cAuth, 'patch', '/settings/payments', { autoAcknowledgePayment: false })
      const passedTest = await call(cAuth, 'post', '/settings/payments/test-connection', {})
      assert.equal(passedTest.status, 200)
      assert.equal(passedTest.body.ok, true)
      assert.equal(passedTest.body.settings.status, 'Connected (Test Mode · API Polling)')
      assert.equal(passedTest.body.settings.keyHint.includes('secret'), false)
    })

    await t.test('standard link generation, reuse without duplication, environment isolation, and uncertain creation recovery', async () => {
      const prodRow = {
        ...sampleRow(0),
        number: 'PROD-LIVE-INV-1',
        total: '30000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -20),
        due: shiftDate(today(), -5),
        is_test: false,
      }
      const createdProdInv = await call(cAuth, 'post', '/invoices', prodRow)
      assert.equal(createdProdInv.status, 201)
      assert.equal(
        (await call(cAuth, 'post', `/invoices/${createdProdInv.body.id}/payment-link`, {})).status,
        403,
      )

      const row = {
        ...sampleRow(0),
        number: 'RZP-INV-100',
        total: '30000.00',
        opening_paid: '5000.00',
        issued: shiftDate(today(), -20),
        due: shiftDate(today(), -5),
        is_test: true,
      }
      const createdInv = await call(cAuth, 'post', '/invoices', row)
      assert.equal(createdInv.status, 201)
      inv1Id = createdInv.body.id

      const otherInv = await call(cOther, 'post', '/invoices', { ...row, number: 'OTHER-INV-1' })
      assert.equal(otherInv.status, 201)
      assert.equal(
        (await call(cOther, 'post', `/invoices/${otherInv.body.id}/payment-link`, {})).status,
        403,
      )

      state.timeoutAfterCreate = true
      const timedOut = await call(cAuth, 'post', `/invoices/${inv1Id}/payment-link`, {})
      assert.equal(timedOut.status, 502)

      const recovered = await call(cAuth, 'post', `/invoices/${inv1Id}/payment-link`, {})
      assert.equal(recovered.status, 200)
      assert.equal(recovered.body.reused, true)
      assert.equal(state.createCalls, 1)

      const link = recovered.body.link
      assert.equal(link.amount_paise, 2500000)
      assert.equal(link.callback_url, 'https://billing.example.test/payment/status')
      const remoteLink = state.links.get(link.provider_payment_link_id)
      assert.equal(remoteLink.accept_partial, true)

      const secondClick = await call(cAuth, 'post', `/invoices/${inv1Id}/payment-link`, {})
      assert.equal(secondClick.status, 200)
      assert.equal(secondClick.body.reused, true)
      assert.equal(state.createCalls, 1)
    })

    await t.test('a signed callback or event cannot apply an unrelated capture based on notes', async () => {
      const link = (await call(cAuth, 'get', `/invoices/${inv1Id}/payment-links`)).body.links[0]
      const payment = {
        id: 'pay_unrelated', amount: 100, currency: 'INR', status: 'captured',
        notes: { invoice_id: String(inv1Id), workspace_id: String(bAuth), reference_id: link.reference_id },
      }
      state.payments.set(payment.id, payment)
      const params = {
        razorpay_payment_link_id: link.provider_payment_link_id,
        razorpay_payment_link_reference_id: link.reference_id,
        razorpay_payment_link_status: 'paid',
        razorpay_payment_id: payment.id,
      }
      const callback = () => request(app).get('/api/payment-status').query({
        ...params, razorpay_signature: signCallback(params, env.RAZORPAY_KEY_SECRET),
      })
      const previousMode = env.RAZORPAY_MODE
      try {
        env.RAZORPAY_MODE = 'live'
        assert.equal((await callback()).body.verified, false)
      } finally {
        env.RAZORPAY_MODE = previousMode
      }
      assert.equal((await callback()).body.verified, false)
      const event = JSON.stringify({
        event: 'payment.captured', account_id: 'acc_qa_primary', payload: { payment: { entity: payment } },
      })
      const result = await request(app).post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(event, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_unrelated')
        .send(event)
      assert.equal(result.body.processed, false)
      const remote = state.links.get(link.provider_payment_link_id)
      try {
        remote.payments = [{ payment_id: payment.id }]
        state.payments.set(payment.id, { ...payment, id: 'pay_different' })
        assert.equal((await callback()).body.verified, false)
        state.payments.set(payment.id, { ...payment, currency: 'USD' })
        assert.equal((await callback()).body.verified, false)
        state.payments.set(payment.id, { ...payment, amount: 1.5 })
        assert.equal((await callback()).body.verified, false)
      } finally {
        remote.payments = null
        state.payments.delete(payment.id)
      }
      assert.equal((await call(cAuth, 'get', `/invoices/${inv1Id}`)).body.outstanding, '25000.00')
    })

    await t.test('partial payment webhook, duplicate dedup, forged signature rejection, and agent/mail link attachment', async () => {
      const linkData = (await call(cAuth, 'get', `/invoices/${inv1Id}/payment-links`)).body.links[0]
      const pay1Id = 'pay_qa_partial_1'
      const nowSec = Math.floor(Date.now() / 1000)
      state.payments.set(pay1Id, {
        id: pay1Id,
        status: 'captured',
        amount: 1000000,
        currency: 'INR',
        method: 'upi',
        order_id: 'order_qa_1',
        created_at: nowSec,
        notes: {
          workspace_id: String(bAuth),
          invoice_id: String(inv1Id),
          reference_id: linkData.reference_id,
        },
      })
      const remoteLink = state.links.get(linkData.provider_payment_link_id)
      remoteLink.status = 'partially_paid'
      remoteLink.amount_paid = 1000000
      remoteLink.payments = [
        { payment_id: pay1Id, status: 'captured', amount: 1000000, method: 'upi', created_at: nowSec },
      ]

      const evt1Body = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment_link.partially_paid',
        payload: {
          payment_link: { entity: remoteLink },
          payment: { entity: state.payments.get(pay1Id) },
        },
      })

      const forgedRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', 'deadbeef'.repeat(8))
        .send(evt1Body)
      assert.equal(forgedRes.status, 400)

      const wrongAccountBody = JSON.stringify({
        account_id: 'acc_wrong_999',
        event: 'payment.captured',
        payload: { payment: { entity: state.payments.get(pay1Id) } },
      })
      const wrongAccRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(wrongAccountBody, env.RAZORPAY_WEBHOOK_SECRET))
        .send(wrongAccountBody)
      assert.equal(wrongAccRes.status, 403)

      const [ok1, okDup] = await Promise.all([
        request(app)
          .post('/api/webhooks/razorpay')
          .set('Content-Type', 'application/json')
          .set('X-Razorpay-Signature', signWebhook(evt1Body, env.RAZORPAY_WEBHOOK_SECRET))
          .set('X-Razorpay-Event-Id', 'evt_partial_1')
          .send(evt1Body),
        request(app)
          .post('/api/webhooks/razorpay')
          .set('Content-Type', 'application/json')
          .set('X-Razorpay-Signature', signWebhook(evt1Body, env.RAZORPAY_WEBHOOK_SECRET))
          .set('X-Razorpay-Event-Id', 'evt_partial_1')
          .send(evt1Body),
      ])
      assert.equal(ok1.status, 200)
      assert.equal(okDup.status, 200)

      const secondEventSamePayBody = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.captured',
        payload: { payment: { entity: state.payments.get(pay1Id) } },
      })
      const secondEvt = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(secondEventSamePayBody, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_captured_dup_pay1')
        .send(secondEventSamePayBody)
      assert.equal(secondEvt.status, 200)

      const invAfter = (await call(cAuth, 'get', `/invoices/${inv1Id}`)).body
      assert.equal(invAfter.outstanding, '15000.00')
      assert.equal(invAfter.financial, 'Partially paid')
      assert.equal(invAfter.razorpay_recovered, '0.00')
      assert.equal(invAfter.test_recovered, '10000.00')
      assert.equal(invAfter.payments.length, 1)
      assert.equal(invAfter.payments[0].payment_source, 'Razorpay')
      assert.equal(invAfter.payments[0].is_test, 1)
      assert.equal(invAfter.payments[0].provider_payment_id, pay1Id)

      const settingsAfter = await call(cAuth, 'get', '/settings/payments')
      assert.equal(settingsAfter.body.status, 'Connected & Verified (Test Mode)')

      const shareRes = await call(cAuth, 'post', `/invoices/${inv1Id}/payment-link/share`, {})
      assert.equal(shareRes.status, 201)
      const invWithDraft = (await call(cAuth, 'get', `/invoices/${inv1Id}`)).body
      const pendingDraft = invWithDraft.approvals.find((a) => a.state === 'Pending')
      assert.equal(pendingDraft.kind, 'PaymentLink')
      assert.ok(pendingDraft.payment_link_id)
      let sentMail = null
      const approved = await approve(bAuth, pendingDraft.id, pendingDraft.version, () => ({
        async sendMail(msg) {
          sentMail = msg
          return { accepted: [msg.to], response: '250 2.0.0 OK' }
        },
      }))
      assert.equal(approved.state, 'Accepted')
      assert.ok(sentMail.html.includes('Pay Invoice Now'))
      assert.ok(sentMail.html.includes('Razorpay Test Mode'))
      assert.ok(sentMail.html.includes(linkData.short_url))
    })

    await t.test('failed payment, callback verification, full settlement, and acknowledgement flow', async () => {
      const linkData = (await call(cAuth, 'get', `/invoices/${inv1Id}/payment-links`)).body.links[0]
      const failedId = 'pay_qa_failed_1'
      state.payments.set(failedId, {
        id: failedId,
        status: 'failed',
        amount: 1500000,
        currency: 'INR',
        method: 'card',
        error_code: 'BAD_REQUEST_ERROR',
        error_description: 'Payment cancelled by buyer',
      })
      const failEvt = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.failed',
        payload: { payment: { entity: state.payments.get(failedId) } },
      })
      const failRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(failEvt, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_failed_1')
        .send(failEvt)
      assert.equal(failRes.status, 200)
      assert.equal((await call(cAuth, 'get', `/invoices/${inv1Id}`)).body.outstanding, '15000.00')

      const pay2Id = 'pay_qa_final_2'
      const nowSec = Math.floor(Date.now() / 1000)
      state.payments.set(pay2Id, {
        id: pay2Id,
        status: 'captured',
        amount: 1500000,
        currency: 'INR',
        method: 'netbanking',
        order_id: 'order_qa_2',
        created_at: nowSec,
        notes: {
          workspace_id: String(bAuth),
          invoice_id: String(inv1Id),
          reference_id: linkData.reference_id,
        },
      })
      const remoteLink = state.links.get(linkData.provider_payment_link_id)
      remoteLink.status = 'paid'
      remoteLink.amount_paid = 2500000
      remoteLink.payments.push({ payment_id: pay2Id, status: 'captured', amount: 1500000 })

      const cbParams = {
        razorpay_payment_link_id: linkData.provider_payment_link_id,
        razorpay_payment_link_reference_id: linkData.reference_id,
        razorpay_payment_link_status: 'paid',
        razorpay_payment_id: pay2Id,
      }
      const badCb = await request(app).get('/api/payment-status').query({
        ...cbParams,
        razorpay_signature: 'aa'.repeat(32),
      })
      assert.equal(badCb.status, 200)
      assert.equal(badCb.body.verified, false)

      const goodCb = await request(app).get('/api/payment-status').query({
        ...cbParams,
        razorpay_signature: signCallback(cbParams, env.RAZORPAY_KEY_SECRET),
      })
      assert.equal(goodCb.status, 200)
      assert.equal(goodCb.body.verified, true)
      assert.equal(goodCb.body.status, 'paid')
      assert.equal(goodCb.body.remainingBalance, '0.00')

      const settled = (await call(cAuth, 'get', `/invoices/${inv1Id}`)).body
      assert.equal(settled.financial, 'Paid')
      assert.equal(settled.test_settled, true)
      assert.equal(settled.recovery, 'Closed')
      assert.equal(settled.razorpay_recovered, '0.00')
      assert.equal(settled.test_recovered, '25000.00')

      const ackRes = await tx((db) =>
        executeTool(
          db,
          bAuth,
          inv1Id,
          null,
          'prepare_payment_acknowledgement',
          {
            subject: 'Payment received for Invoice RZP-INV-100',
            body: 'Thank you for completing payment of INR 25000.00 on Invoice RZP-INV-100.',
            reason: 'Full invoice settlement verified via Razorpay.',
          },
          'PaymentReceived',
        ),
      )
      assert.ok(ackRes.draft)
      const ackApproval = await one('SELECT * FROM approvals WHERE id=?', [ackRes.draft])
      assert.equal(ackApproval.kind, 'Acknowledgement')
      assert.match(ackApproval.body, /Test Mode/i)
      let ackMsg = null
      const ackSent = await approve(bAuth, ackApproval.id, ackApproval.version, () => ({
        async sendMail(msg) {
          ackMsg = msg
          return { accepted: [msg.to], response: '250 2.0.0 OK' }
        },
      }))
      assert.equal(ackSent.state, 'Accepted')
      assert.ok(ackMsg.inReplyTo)
    })

    await t.test('refund reversal, dispute chargeback lost, manual duplicate guard, and PDF report', async () => {
      const pay2Id = 'pay_qa_final_2'
      const rfndId = 'rfnd_qa_1'
      state.refunds.set(rfndId, {
        id: rfndId,
        payment_id: pay2Id,
        amount: 500000,
        currency: 'INR',
        status: 'processed',
      })
      state.refundsByPayment.set(pay2Id, [state.refunds.get(rfndId)])
      const rfndBody = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'refund.processed',
        payload: { refund: { entity: state.refunds.get(rfndId) } },
      })
      const rfndRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(rfndBody, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_refund_1')
        .send(rfndBody)
      assert.equal(rfndRes.status, 200)
      assert.equal(rfndRes.body.processed, true, JSON.stringify(rfndRes.body))

      const invAfterRefund = (await call(cAuth, 'get', `/invoices/${inv1Id}`)).body
      assert.equal(invAfterRefund.payments.length, 2)
      assert.equal(invAfterRefund.refunded, '0.00')
      assert.equal(invAfterRefund.test_refunded, '5000.00')
      assert.equal(invAfterRefund.outstanding, '5000.00')
      assert.equal(invAfterRefund.financial, 'Partially paid')

      const dispId = 'disp_qa_1'
      state.disputes.set(dispId, {
        id: dispId,
        payment_id: pay2Id,
        amount: 1000000,
        phase: 'chargeback',
        reason_code: 'fraudulent',
        status: 'open',
      })
      const dispOpenBody = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.dispute.created',
        payload: { dispute: { entity: state.disputes.get(dispId) } },
      })
      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(dispOpenBody, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_disp_open')
        .send(dispOpenBody)
      assert.equal((await call(cAuth, 'get', `/invoices/${inv1Id}`)).body.disputed, 1)

      state.disputes.get(dispId).status = 'lost'
      const dispLostBody = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.dispute.lost',
        payload: { dispute: { entity: state.disputes.get(dispId) } },
      })
      const dispLostRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(dispLostBody, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_disp_lost')
        .send(dispLostBody)
      assert.equal(dispLostRes.body.processed, true, JSON.stringify(dispLostRes.body))

      const afterLost = (await call(cAuth, 'get', `/invoices/${inv1Id}`)).body
      assert.equal(afterLost.refunded, '0.00')
      assert.equal(afterLost.test_refunded, '15000.00')
      assert.equal(afterLost.outstanding, '15000.00')

      const dupManual = await call(cAuth, 'post', `/invoices/${inv1Id}/payments`, {
        amount: '1000.00',
        paid_on: today(),
        method: 'UPI',
        reference: pay2Id,
        confirmed: true,
        request_key: randomUUID(),
      })
      assert.equal(dupManual.status, 409)

      const pdfRes = await cAuth.http
        .get(`/api/invoices/${inv1Id}/evidence`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => cb(null, Buffer.concat(chunks)))
        })
      assert.equal(pdfRes.status, 200)
      const parser = new PDFParse({ data: new Uint8Array(pdfRes.body) })
      try {
        const { text } = await parser.getText()
        assert.match(text, /pay_qa_partial_1/)
        assert.match(text, /Razorpay/)
        assert.match(text, /Test Mode/i)
      } finally {
        await parser.destroy()
      }
    })

    await t.test('overpayment needs review, stale link auto-cancel on manual settle, and retry recovery', async () => {
      const inv2Res = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(1),
        number: 'RZP-INV-200',
        total: '4000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -10),
        due: shiftDate(today(), -2),
        is_test: true,
      })
      inv2Id = inv2Res.body.id
      const createdLink = (await call(cAuth, 'post', `/invoices/${inv2Id}/payment-link`, {})).body.link

      const payOverId = 'pay_qa_over_1'
      const nowSec = Math.floor(Date.now() / 1000)
      state.payments.set(payOverId, {
        id: payOverId,
        status: 'captured',
        amount: 600000,
        currency: 'INR',
        method: 'upi',
        created_at: nowSec,
        notes: {
          workspace_id: String(bAuth),
          invoice_id: String(inv2Id),
          reference_id: createdLink.reference_id,
        },
      })
      state.links.get(createdLink.provider_payment_link_id).payments = [{ payment_id: payOverId }]
      const overEvt = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.captured',
        payload: { payment: { entity: state.payments.get(payOverId) } },
      })
      await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(overEvt, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_over_1')
        .send(overEvt)

      const inv2After = (await call(cAuth, 'get', `/invoices/${inv2Id}`)).body
      assert.equal(inv2After.outstanding, '0.00')
      assert.equal(inv2After.payment_reconciliations.some((r) => r.event_kind === 'Overpayment' && r.status === 'NeedsReview'), true)
      assert.equal(inv2After.followup_tasks.some((t) => t.kind === 'Payment Review' && t.state === 'Pending'), true)

      const inv3Res = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(2),
        number: 'RZP-INV-300',
        total: '8000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -10),
        due: shiftDate(today(), -1),
        is_test: true,
      })
      inv3Id = inv3Res.body.id
      const link3 = (await call(cAuth, 'post', `/invoices/${inv3Id}/payment-link`, {})).body.link
      const prevCancels = state.cancelCalls
      const manPay = await call(cAuth, 'post', `/invoices/${inv3Id}/payments`, {
        amount: '8000.00',
        paid_on: today(),
        method: 'Bank transfer',
        reference: 'NEFT-MAN-300',
        confirmed: true,
        request_key: randomUUID(),
      })
      assert.equal(manPay.status, 201)
      assert.equal(state.cancelCalls, prevCancels + 1)
      assert.equal(state.links.get(link3.provider_payment_link_id).status, 'cancelled')

      const inv4Res = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(3),
        number: 'RZP-INV-400',
        total: '2000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -10),
        due: shiftDate(today(), -1),
        is_test: true,
      })
      const inv4Id = inv4Res.body.id
      const link4 = (await call(cAuth, 'post', `/invoices/${inv4Id}/payment-link`, {})).body.link
      const pay4Id = 'pay_qa_retry_1'
      state.links.get(link4.provider_payment_link_id).payments = [{ payment_id: pay4Id }]
      const retryEvt = JSON.stringify({
        account_id: 'acc_qa_primary',
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: pay4Id,
              status: 'captured',
              amount: 200000,
              currency: 'INR',
              notes: { workspace_id: String(bAuth), invoice_id: String(inv4Id), reference_id: link4.reference_id },
            },
          },
        },
      })
      const firstFail = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', signWebhook(retryEvt, env.RAZORPAY_WEBHOOK_SECRET))
        .set('X-Razorpay-Event-Id', 'evt_retry_4')
        .send(retryEvt)
      assert.equal(firstFail.status, 200)
      assert.equal(firstFail.body.processed, false)

      state.payments.set(pay4Id, {
        id: pay4Id,
        status: 'captured',
        amount: 200000,
        currency: 'INR',
        method: 'upi',
        created_at: nowSec,
        notes: { workspace_id: String(bAuth), invoice_id: String(inv4Id), reference_id: link4.reference_id },
      })
      await query(
        "UPDATE payment_webhook_events SET next_retry_at=DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE event_id='evt_retry_4'",
      )
      await reconcilePendingPayments(bAuth)
      const inv4After = (await call(cAuth, 'get', `/invoices/${inv4Id}`)).body
      assert.equal(inv4After.financial, 'Paid')

      const sumRes = await call(cAuth, 'get', '/dashboard/summary')
      assert.equal(sumRes.status, 200)
      assert.equal(Number(sumRes.body.totals.reconciliation_issues_count) >= 1, true)
      assert.equal(sumRes.body.totals.recovered, '0.00')
      assert.equal(sumRes.body.totals.razorpay_recovered, '0.00')
      assert.equal(Number(sumRes.body.totals.test_recovered) >= 16000, true)
    })

    await t.test('webhook-disabled localhost API polling reconciliation and payment-link agent enforcement', async () => {
      env.RAZORPAY_WEBHOOK_ENABLED = 'false'
      env.RAZORPAY_WEBHOOK_SECRET = ''
      env.RAZORPAY_POLLING_ENABLED = 'true'

      const cfgView = await call(cAuth, 'get', '/settings/payments')
      assert.equal(cfgView.status, 200)
      assert.equal(cfgView.body.webhookEnabled, false)
      assert.equal(cfgView.body.webhookStatus, 'Not configured')
      assert.equal(cfgView.body.status, 'Connected (Test Mode · API Polling)')

      const disabledHookRes = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .send('{}')
      assert.equal(disabledHookRes.status, 503)

      const invPollRes = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(4),
        buyer: 'Cedar Homeware (Demo)',
        number: 'RZP-POLL-500',
        total: '12000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -12),
        due: shiftDate(today(), -3),
        is_test: true,
      })
      const invPollId = invPollRes.body.id

      // Simulate agent handling a buyer reply asking for payment link
      await assert.rejects(
        tx((db) =>
          executeTool(
            db,
            bAuth,
            invPollId,
            null,
            'create_email_draft',
            {
              kind: 'Clarification',
              subject: 'Payment Link — Invoice RZP-POLL-500',
              body: 'Dear Cedar Homeway (Demo) Team, please let us know.',
              reason: 'Buyer asked for a payment link',
            },
            'Reply',
            { paymentLinkRequested: true },
          ),
        ),
        /get_or_create_payment_link first/,
      )

      const toolLink = await executeTool(
        undefined,
        bAuth,
        invPollId,
        null,
        'get_or_create_payment_link',
        {},
        'Reply',
      )
      assert.ok(toolLink.short_url.startsWith('https://rzp.io/'))
      assert.equal(toolLink.is_test_mode, true)

      const draftToolRes = await tx((db) =>
        executeTool(
          db,
          bAuth,
          invPollId,
          null,
          'create_email_draft',
          {
            kind: 'Clarification',
            subject: 'Payment Link — Invoice RZP-POLL-500',
            body: 'Dear Cedar Homeway (Demo) Team,\nPlease complete payment via [ACTUAL PROVIDER-RETURNED PAYMENT URL]',
            reason: 'Buyer requested Razorpay test payment link.',
          },
          'Reply',
          { paymentLinkRequested: true },
        ),
      )
      assert.equal(draftToolRes.kind, 'PaymentLink')
      const savedDraft = await one('SELECT * FROM approvals WHERE id=?', [draftToolRes.draft])
      assert.ok(savedDraft.body.includes(toolLink.short_url))
      assert.ok(savedDraft.body.includes('Cedar Homeware'))
      assert.equal(savedDraft.body.includes('Homeway'), false)
      assert.match(savedDraft.body, /Test Mode/i)

      // Buyer pays via hosted Razorpay Test Checkout without any webhook firing
      const payPollId = 'pay_qa_poll_only_1'
      const nowSec = Math.floor(Date.now() / 1000)
      state.payments.set(payPollId, {
        id: payPollId,
        status: 'captured',
        amount: 1200000,
        currency: 'INR',
        method: 'upi',
        order_id: 'order_qa_poll_1',
        created_at: nowSec,
        notes: { workspace_id: String(bAuth), invoice_id: String(invPollId) },
      })
      const remotePollLink = state.links.get(toolLink.provider_payment_link_id)
      remotePollLink.status = 'paid'
      remotePollLink.amount_paid = 1200000
      remotePollLink.payments = [
        { payment_id: payPollId, status: 'captured', amount: 1200000, method: 'upi', created_at: nowSec },
      ]

      // Repeated polling detects payment once and idempotently skips duplicates
      await reconcilePendingPayments(bAuth)
      await reconcilePendingPayments(bAuth)
      const polledInv = (await call(cAuth, 'get', `/invoices/${invPollId}`)).body
      assert.equal(polledInv.financial, 'Paid')
      assert.equal(polledInv.test_settled, true)
      assert.equal(polledInv.test_recovered, '12000.00')
      assert.equal(polledInv.verified, '0.00')
      assert.equal(polledInv.payments.length, 1)
      assert.equal(polledInv.payments[0].verification_source, 'Razorpay Poll')

      state.maxLinkAmountPaise = 5000000
      const invCapRes = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(5),
        buyer: 'Cedar Homeware (Demo)',
        number: 'RZP-CAP-650',
        total: '65000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -15),
        due: shiftDate(today(), -4),
        is_test: true,
      })
      const invCapId = invCapRes.body.id
      const capLink = await executeTool(undefined, bAuth, invCapId, null, 'get_or_create_payment_link', {}, 'Reply')
      assert.equal(capLink.link_amount, '50000.00')
      assert.equal(capLink.is_installment_tranche, true)
      const capDraft = await tx((db) =>
        executeTool(
          db,
          bAuth,
          invCapId,
          null,
          'create_email_draft',
          {
            kind: 'PaymentLink',
            subject: 'Payment Link — Invoice RZP-CAP-650',
            body: `Dear Cedar Homeware (Demo) Team,\nPlease complete installment payment via ${capLink.short_url}`,
            reason: 'Installment tranche link within gateway cap.',
          },
          'Reply',
          { paymentLinkRequested: true },
        ),
      )
      const capApproval = await one('SELECT * FROM approvals WHERE id=?', [capDraft.draft])
      const capApproved = await approve(bAuth, capApproval.id, capApproval.version, () => ({
        async sendMail(msg) {
          return { accepted: [msg.to], response: '250 2.0.0 OK' }
        },
      }))
      assert.equal(capApproved.state, 'Accepted')
      state.maxLinkAmountPaise = 0

      // Test public unauthenticated receipt callback: pending (authorized) -> scoped poll -> captured partial -> final full settlement + non-duplicate acknowledgements
      await call(cAuth, 'patch', '/settings/payments', { autoAcknowledgePayment: true })
      env.SESSION_SECRET = 'integration_test_session_secret_32_plus_chars'
      state.maxLinkAmountPaise = 5000000
      const invSeqRes = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(6),
        buyer: 'Cedar Homeware (Demo)',
        number: 'RZP-SEQ-650',
        total: '65000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -14),
        due: shiftDate(today(), -4),
        is_test: true,
      })
      const invSeqId = invSeqRes.body.id
      const seqLinkRes = await call(cAuth, 'post', `/invoices/${invSeqId}/payment-link`, {})
      assert.ok([200, 201].includes(seqLinkRes.status))
      const seqLink = seqLinkRes.body.link
      assert.equal(seqLink.amount, '50000.00')
      assert.equal(seqLink.is_tranche, 1)

      const payPartialId = 'pay_qa_seq_partial_1'
      const tSec = Math.floor(Date.now() / 1000)
      state.payments.set(payPartialId, {
        id: payPartialId,
        status: 'authorized',
        amount: 5000000,
        currency: 'INR',
        method: 'upi',
        order_id: 'order_qa_seq_1',
        created_at: tSec,
        notes: { workspace_id: String(bAuth), invoice_id: String(invSeqId) },
      })

      const signCb = (fields) =>
        createHmac('sha256', env.RAZORPAY_KEY_SECRET)
          .update(
            `${fields.razorpay_payment_link_id}|${fields.razorpay_payment_link_reference_id}|${fields.razorpay_payment_link_status}|${fields.razorpay_payment_id}`,
          )
          .digest('hex')

      const pendingCbParams = {
        razorpay_payment_link_id: seqLink.provider_payment_link_id,
        razorpay_payment_link_reference_id: seqLink.reference_id,
        razorpay_payment_link_status: 'paid',
        razorpay_payment_id: payPartialId,
      }
      pendingCbParams.razorpay_signature = signCb(pendingCbParams)

      // No cookies/auth header at all — must succeed without "Please sign in."
      const publicPendingRes = await request(app).get('/api/payment-status').query(pendingCbParams)
      assert.equal(publicPendingRes.status, 200)
      assert.equal(publicPendingRes.body.status, 'pending')
      assert.equal(publicPendingRes.body.verified, false)
      assert.equal(publicPendingRes.body.webhookEnabled, false)
      assert.equal(publicPendingRes.body.pollingEnabled, true)
      assert.ok(publicPendingRes.body.receiptToken)

      // Tampered scoped token is rejected cleanly without auth error or invoice leak
      const badTokenRes = await request(app)
        .get('/api/payment-status/receipt')
        .query({ token: publicPendingRes.body.receiptToken + 'x' })
      assert.equal(badTokenRes.status, 200)
      assert.equal(badTokenRes.body.status, 'unverified')

      // Transition payment to captured & run listener-backed receipt polling + duplicate poll concurrently
      state.payments.get(payPartialId).status = 'captured'
      const remoteSeqLink = state.links.get(seqLink.provider_payment_link_id)
      remoteSeqLink.status = 'paid'
      remoteSeqLink.amount_paid = 5000000
      remoteSeqLink.payments = [
        { payment_id: payPartialId, status: 'captured', amount: 5000000, method: 'upi', created_at: tSec },
      ]

      let ackRuns = 0
      registerSettlementListener(async ({ businessId, invoiceId, reconciliationId, amount, remainingBalance }) => {
        ackRuns++
        await tx((db) =>
          executeTool(
            db,
            businessId,
            invoiceId,
            null,
            'prepare_payment_acknowledgement',
            {
              subject: `Acknowledgement: ${amount} received (${remainingBalance} remaining)`,
              body: `Thank you for your verified Test Mode payment of INR ${amount}. Remaining balance is INR ${remainingBalance}.`,
              reason: 'Automated post-payment verification test.',
            },
            'PaymentReceived',
            { paymentContext: { reconciliationId, amount, remainingBalance } },
          ),
        )
      })

      try {
        const publicCapturedRes = await request(app)
          .get('/api/payment-status/receipt')
          .query({ token: publicPendingRes.body.receiptToken })
        assert.equal(publicCapturedRes.status, 200)
        assert.equal(publicCapturedRes.body.verified, true)
        assert.equal(publicCapturedRes.body.status, 'partially_paid')
        assert.equal(publicCapturedRes.body.amountPaid, '50000.00')
        assert.equal(publicCapturedRes.body.remainingBalance, '15000.00')
        assert.equal(publicCapturedRes.body.isTest, true)

        // Repeated polling / callback replay / processPendingPaymentAi produces zero duplicate drafts
        await reconcilePendingPayments(bAuth)
        await processPendingPaymentAi(bAuth)
        await request(app).get('/api/payment-status').query(pendingCbParams)
        assert.equal(ackRuns, 1)

        const partialAckDraft = await one(
          "SELECT * FROM approvals WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' ORDER BY id DESC LIMIT 1",
          [bAuth, invSeqId],
        )
        assert.equal(partialAckDraft.state, 'Pending')
        assert.equal(partialAckDraft.balance, '15000.00')
        assert.match(partialAckDraft.body, /15000\.00/)

        // Approve and send partial acknowledgement (verifies mail.js allows partial ACK cleanly)
        const approvedPartialAck = await approve(bAuth, partialAckDraft.id, partialAckDraft.version, () => ({
          async sendMail(msg) {
            return { accepted: [msg.to], response: '250 2.0.0 OK' }
          },
        }))
        assert.equal(approvedPartialAck.state, 'Accepted')

        // Now generate final INR 15,000 link, settle completely, and verify second final acknowledgement draft succeeds!
        const finalLinkRes = await call(cAuth, 'post', `/invoices/${invSeqId}/payment-link`, {})
        assert.ok([200, 201].includes(finalLinkRes.status))
        const finalLink = finalLinkRes.body.link
        assert.equal(finalLink.amount, '15000.00')

        const payFinalId = 'pay_qa_seq_final_2'
        state.payments.set(payFinalId, {
          id: payFinalId,
          status: 'captured',
          amount: 1500000,
          currency: 'INR',
          method: 'upi',
          order_id: 'order_qa_seq_2',
          created_at: tSec + 30,
          notes: { workspace_id: String(bAuth), invoice_id: String(invSeqId) },
        })
        const remoteFinal = state.links.get(finalLink.provider_payment_link_id)
        remoteFinal.status = 'paid'
        remoteFinal.amount_paid = 1500000
        remoteFinal.payments = [
          { payment_id: payFinalId, status: 'captured', amount: 1500000, method: 'upi', created_at: tSec + 30 },
        ]
        await reconcilePendingPayments(bAuth)
        assert.equal(ackRuns, 2)

        const settledInv = (await call(cAuth, 'get', `/invoices/${invSeqId}`)).body
        assert.equal(settledInv.financial, 'Paid')
        assert.equal(settledInv.test_settled, true)
        assert.equal(settledInv.outstanding, '0.00')
        const finalAckDraft = await one(
          "SELECT * FROM approvals WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' ORDER BY id DESC LIMIT 1",
          [bAuth, invSeqId],
        )
        assert.equal(finalAckDraft.balance, '0.00')
        assert.notEqual(finalAckDraft.id, partialAckDraft.id)

        // Provider-confirmed failed attempt never marks invoice paid and returns status=failed publicly
        const payFailId = 'pay_qa_failed_attempt_1'
        state.payments.set(payFailId, {
          id: payFailId,
          status: 'failed',
          amount: 1500000,
          currency: 'INR',
          method: 'upi',
          error_description: 'UPI collect request declined by bank.',
          created_at: tSec + 40,
        })
        const failCb = {
          razorpay_payment_link_id: finalLink.provider_payment_link_id,
          razorpay_payment_link_reference_id: finalLink.reference_id,
          razorpay_payment_link_status: 'created',
          razorpay_payment_id: payFailId,
        }
        failCb.razorpay_signature = signCb(failCb)
        const failRes = await request(app).get('/api/payment-status').query(failCb)
        assert.equal(failRes.status, 200)
        assert.equal(failRes.body.status, 'failed')
        assert.equal(failRes.body.verified, false)
        assert.match(failRes.body.failureReason, /declined by bank/i)
      } finally {
        state.maxLinkAmountPaise = 0
        registerSettlementListener(null)
      }
    })

    await t.test('upload/confirm environment selection, targeted safe reclassification, test copy isolation, and live-payment lock guard', async () => {
      // 1. Live invoice without payment can safely create an isolated Test Mode copy without modifying the original
      const liveSrcRes = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(0),
        number: 'LIVE-SRC-ENV-1',
        total: '1000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -10),
        due: shiftDate(today(), -2),
        is_test: false,
      })
      assert.equal(liveSrcRes.status, 201)
      const liveSrcId = liveSrcRes.body.id

      // Blocked in Test Mode with readable business message
      const blockedLink = await call(cAuth, 'post', `/invoices/${liveSrcId}/payment-link`, {})
      assert.equal(blockedLink.status, 403)
      assert.match(blockedLink.body.error, /classified as a live business invoice/i)

      // Create Test Mode Copy -> original remains is_test=false with full ₹1,000 balance
      const copyRes = await call(cAuth, 'post', `/invoices/${liveSrcId}/test-copy`, { confirmed: true })
      assert.equal(copyRes.status, 201)
      assert.equal(copyRes.body.invoice.is_test, true)
      assert.equal(copyRes.body.invoice.number, 'LIVE-SRC-ENV-1-TEST')
      const origAfterCopy = (await call(cAuth, 'get', `/invoices/${liveSrcId}`)).body
      assert.equal(origAfterCopy.is_test, false)
      assert.equal(origAfterCopy.outstanding, '1000.00')

      // Test copy can generate a Razorpay Test Mode link cleanly
      const copyLinkRes = await call(cAuth, 'post', `/invoices/${copyRes.body.id}/payment-link`, {})
      assert.equal(copyLinkRes.status, 201)
      assert.equal(copyLinkRes.body.link.is_test, 1)

      // 2. Targeted reclassification works when live payment history is absent, and is strictly blocked (409) when live payments exist
      const reclassOk = await call(cAuth, 'post', `/invoices/${liveSrcId}/environment`, {
        is_test: true,
        confirmed: true,
        reason: 'QA confirmed test invoice',
      })
      assert.equal(reclassOk.status, 200)
      assert.equal(reclassOk.body.invoice.is_test, true)

      const livePaidRes = await call(cAuth, 'post', '/invoices', {
        ...sampleRow(0),
        number: 'LIVE-PAID-LOCK-1',
        total: '2000.00',
        opening_paid: '0.00',
        issued: shiftDate(today(), -10),
        due: shiftDate(today(), -2),
        is_test: false,
      })
      assert.equal(livePaidRes.status, 201)
      const livePaidId = livePaidRes.body.id
      const manPay = await cAuth.http
        .post(`/api/invoices/${livePaidId}/payments`)
        .set('X-CSRF-Token', cAuth.csrf)
        .field('amount', '500.00')
        .field('paid_on', today())
        .field('method', 'UPI')
        .field('confirmed', 'true')
        .field('request_key', randomUUID())
      assert.equal(manPay.status, 201)

      const blockedReclass = await call(cAuth, 'post', `/invoices/${livePaidId}/environment`, {
        is_test: true,
        confirmed: true,
      })
      assert.equal(blockedReclass.status, 409)
      assert.match(blockedReclass.body.error, /verified live payment history/i)

      // 3. Batch CSV upload/confirm supports batch & row is_test=true cleanly without affecting defaults
      const csvUpload = Buffer.from(
        'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
          `CSV-TEST-${Date.now()},Test Upload Buyer,uploadtest@example.invalid,${shiftDate(today(), -5)},${today()},1000,0\n`,
      )
      const prev = await cAuth.http
        .post('/api/invoices/upload/preview')
        .set('X-CSRF-Token', cAuth.csrf)
        .attach('files', csvUpload, 'test-mode.csv')
      assert.equal(prev.status, 200)
      const row0 = prev.body.records[0]
      assert.equal(row0.is_test, false)

      const confTest = await call(cAuth, 'post', '/invoices/upload/confirm', {
        batch_id: prev.body.batch_id,
        confirmed: true,
        is_test: true,
        rows: [{ ...row0, confirmed: true }],
      })
      assert.equal(confTest.status, 201)
      const uploadedInv = (await call(cAuth, 'get', `/invoices/${confTest.body.imported_ids[0]}`)).body
      assert.equal(uploadedInv.is_test, true)
      const uploadedLink = await call(cAuth, 'post', `/invoices/${uploadedInv.id}/payment-link`, {})
      assert.equal(uploadedLink.status, 201)
      assert.equal(uploadedLink.body.link.is_test, 1)

      // 4. Centralized defaultInvoiceEnvironment in Settings & Payment Review Retry Workflow
      const setTestDefault = await call(cAuth, 'patch', '/settings/payments', {
        defaultInvoiceEnvironment: 'test',
      })
      assert.equal(setTestDefault.status, 200)
      assert.equal(setTestDefault.body.defaultInvoiceEnvironment, 'test')

      // Manual POST /invoices omitting is_test inherits Test Mode when workspace configured for testing
      const baseRow = { ...sampleRow(0), number: `DEF-TEST-${Date.now()}`, total: '1000.00', opening_paid: '0.00', issued: shiftDate(today(), -5), due: today() }
      delete baseRow.is_test
      const inheritedManual = await call(cAuth, 'post', '/invoices', baseRow)
      assert.equal(inheritedManual.status, 201)
      assert.equal((await call(cAuth, 'get', `/invoices/${inheritedManual.body.id}`)).body.is_test, true)

      // PDF/CSV upload omitting is_test inherits default_invoice_environment = 'test'
      const csvDefaultBuf = Buffer.from(
        'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
          `CSV-DEF-${Date.now()},Default Env Buyer,defenv@example.invalid,${shiftDate(today(), -4)},${today()},1200,0\n`,
      )
      const prevDef = await cAuth.http
        .post('/api/invoices/upload/preview')
        .set('X-CSRF-Token', cAuth.csrf)
        .attach('files', csvDefaultBuf, 'default-env.csv')
      assert.equal(prevDef.status, 200)
      assert.equal(prevDef.body.default_invoice_environment, 'test')
      const { is_test: _omitted, ...rowWithoutIsTest } = prevDef.body.records[0]
      const confDef = await call(cAuth, 'post', '/invoices/upload/confirm', {
        batch_id: prevDef.body.batch_id,
        confirmed: true,
        rows: [{ ...rowWithoutIsTest, confirmed: true }],
      })
      assert.equal(confDef.status, 201)
      assert.equal((await call(cAuth, 'get', `/invoices/${confDef.body.imported_ids[0]}`)).body.is_test, true)

      // Live Mode strictly refuses setting defaultInvoiceEnvironment = 'test'
      env.RAZORPAY_MODE = 'live'
      assert.equal(
        (await call(cAuth, 'patch', '/settings/payments', { defaultInvoiceEnvironment: 'test' })).status,
        409,
      )
      env.RAZORPAY_MODE = 'test'
      await call(cAuth, 'patch', '/settings/payments', { defaultInvoiceEnvironment: 'live' })

      // 5. Payment Review + Clarification retry blocks until environment fixed, then generates once & prevents duplicate sends
      const blockedRevInv = (
        await call(cAuth, 'post', '/invoices', {
          ...sampleRow(0),
          number: `REV-RETRY-${Date.now()}`,
          total: '1000.00',
          opening_paid: '0.00',
          issued: shiftDate(today(), -5),
          due: today(),
          is_test: false,
        })
      ).body.id
      await query(
        "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id,processing_status,analysis) VALUES(?,?,'Incoming','Gmail','buyer@example.invalid','Re: Invoice','Please send me the payment link so I can pay right now.',?,'Processed','Done')",
        [bAuth, blockedRevInv, `<retry-msg-${Date.now()}@example.invalid>`],
      )
      await query(
        "INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,state,task_key) VALUES(?,?,'Payment Review',?,'Payment link generation failed: live business invoice in Test Mode.','Pending',?),(?,?,'Clarification',?,'Buyer requested a payment link, but Razorpay is in test mode while the invoice is classified as live production.','Pending',?)",
        [bAuth, blockedRevInv, today(), `plink_err:${Date.now()}`, bAuth, blockedRevInv, today(), `clar:${Date.now()}`],
      )

      // Retry while still live -> must fail 403 and keep BOTH review tasks Pending
      const earlyRetry = await call(cAuth, 'post', `/invoices/${blockedRevInv}/payment-link/retry-generation`, {})
      assert.equal(earlyRetry.status, 403)
      const stillPending = await query(
        "SELECT id FROM followup_tasks WHERE business_id=? AND invoice_id=? AND state='Pending' AND kind IN ('Payment Review','Clarification')",
        [bAuth, blockedRevInv],
      )
      assert.equal(stillPending.length, 2)

      // Owner fixes environment -> retry creates real link, resolves both tasks, creates 1 PaymentLink draft
      await call(cAuth, 'post', `/invoices/${blockedRevInv}/environment`, { is_test: true, confirmed: true })
      const okRetry = await call(cAuth, 'post', `/invoices/${blockedRevInv}/payment-link/retry-generation`, {})
      assert.equal(okRetry.status, 200)
      assert.equal(okRetry.body.ok, true)
      assert.equal(okRetry.body.resolvedTasks, 2)
      assert.equal(okRetry.body.duplicatePrevented, false)
      assert.ok(okRetry.body.draftId)
      const remainingRev = await query(
        "SELECT id FROM followup_tasks WHERE business_id=? AND invoice_id=? AND state='Pending' AND kind IN ('Payment Review','Clarification')",
        [bAuth, blockedRevInv],
      )
      assert.equal(remainingRev.length, 0)

      // Second retry must NOT prepare duplicate payment link draft
      const secondRetry = await call(cAuth, 'post', `/invoices/${blockedRevInv}/payment-link/retry-generation`, {})
      assert.equal(secondRetry.status, 200)
      assert.equal(secondRetry.body.duplicatePrevented, true)
      assert.equal(secondRetry.body.draftId, null)
    })
  } finally {
    setRazorpayClientFactory(null)
    Object.assign(env, savedEnv)
    await query('DELETE FROM payment_webhook_events WHERE business_id IN (?,?)', [bAuth || 0, bOther || 0]).catch(() => {})
    for (const user of owners) await query('DELETE FROM users WHERE id=?', [user]).catch(() => {})
    await pool.end()
  }
})
