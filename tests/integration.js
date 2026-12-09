// Fixtures create unique, temporary businesses. Never send email or call Gemini.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import bcrypt from 'bcryptjs'
import { PDFParse } from 'pdf-parse'
import { createApp } from '../backend/server.js'
import { query, one, pool, env, tx } from '../backend/db.js'
import { samplePDF, sampleRow } from './fixtures.js'
import { executeTool } from '../backend/agent.js'
import { analyzePending, persistIncoming } from '../backend/mail.js'
import { processDue } from '../backend/jobs.js'
import { today, shiftDate } from '../backend/domain.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
env.GEMINI_API_KEY = ''
env.LIVE_EMAIL_ENABLED = 'false'
const app = createApp(),
  owners = [],
  newClient = () => ({ http: request.agent(app), csrf: '' })
async function call(c, method, url, v) {
  let req = c.http[method]('/api' + url).set('X-CSRF-Token', c.csrf)
  if (v) req = req.send(v)
  const r = await req
  if (r.body.csrf) c.csrf = r.body.csrf
  return r
}
async function signup(c) {
  await call(c, 'get', '/auth/me')
  const data = {
    name: 'Test Owner',
    business: 'Isolated QA',
    email: randomUUID() + '@example.invalid',
    password: 'Correct028465',
    confirm: 'Correct028465',
  }
  const result = await call(c, 'post', '/auth/signup', data)
  assert.equal(result.status, 201, result.text)
  owners.push(result.body.user.id)
  return { data, b: result.body.user.business_id }
}
test('MySQL-backed workspace lifecycle', async (t) => {
  const c = newClient(),
    other = newClient()
  let b, input, id, doc, approval
  try {
    await t.test('protected data and CSRF checks precede mutations', async () => {
      assert.equal((await call(c, 'get', '/invoices')).status, 401)
      assert.equal((await call(c, 'post', '/auth/signup', {})).status, 403)
      await call(c, 'get', '/auth/me')
      for (const okOrigin of ['http://localhost:5000', 'http://127.0.0.1:5000', 'http://localhost:5173']) {
        const okRes = await c.http
          .post('/api/auth/login')
          .set('Origin', okOrigin)
          .set('X-CSRF-Token', c.csrf)
          .send({})
        assert.equal(okRes.status, 422)
      }
      const badOriginRes = await c.http
        .post('/api/auth/login')
        .set('Origin', 'https://evil.example')
        .set('X-CSRF-Token', c.csrf)
        .send({})
      assert.equal(badOriginRes.status, 403)
      assert.equal(badOriginRes.body.error, 'Origin not allowed.')
    })
    await t.test(
      'signup creates an empty workspace, stores hash, and rejects duplicate email',
      async () => {
        ;({ data: input, b } = await signup(c))
        await signup(other)
        assert.deepEqual((await call(c, 'get', '/invoices')).body, [])
        const u = await one('SELECT password_hash FROM users WHERE email=?', [input.email])
        assert.ok(await bcrypt.compare(input.password, u.password_hash))
        assert.notEqual(u.password_hash, input.password)
        assert.equal((await call(c, 'post', '/auth/signup', input)).status, 409)
      },
    )
    await t.test(
      'PDF extraction, correction, saved original and duplicate protection',
      async () => {
        const v = sampleRow(0)
        const response = await c.http
          .post('/api/invoices/extract')
          .set('X-CSRF-Token', c.csrf)
          .attach('file', await samplePDF(v), 'synthetic.pdf')
        assert.equal(response.status, 200, response.text)
        assert.equal(response.body.values.number, v.number)
        doc = response.body.document_id
        const saved = await call(c, 'post', '/invoices', {
          ...v,
          buyer: 'Corrected Company',
          total: '100.10',
          opening_paid: '0.10',
          document_id: doc,
        })
        assert.equal(saved.status, 201, saved.text)
        id = saved.body.id
        assert.equal((await call(c, 'get', '/invoices/' + id)).body.outstanding, '100.00')
        assert.equal((await call(c, 'post', '/invoices', v)).status, 409)
        assert.equal((await call(other, 'get', '/invoices/' + id)).status, 404)
        assert.equal(
          (await call(other, 'get', '/invoices/' + id + '/documents/' + doc)).status,
          404,
        )
      },
    )
    await t.test(
      'CSV preview explains invalid and duplicate rows; confirms valid row only',
      async () => {
        const csv =
          'number,buyer,email,issued,due,total,opening_paid\nQA,Beta,beta@example.invalid,2026-01-01,2026-01-10,350,0\nQA,Beta,beta@example.invalid,2026-01-01,2026-01-10,350,0\nBAD,No email,,2026-01-01,2026-01-10,0,0'
        const r = await c.http
          .post('/api/invoices/import')
          .set('X-CSRF-Token', c.csrf)
          .attach('file', Buffer.from(csv), 'test.csv')
        assert.equal(r.status, 200, r.text)
        const rows = r.body.preview
        assert.equal(rows[0].error, '')
        assert.match(rows[1].error, /Duplicate/)
        assert.ok(rows[2].error)
        assert.equal(
          (
            await call(c, 'post', '/invoices/import', {
              confirmed: true,
              rows: [{ ...rows[0].row, confirmed: true }],
            })
          ).status,
          201,
        )
      },
    )
    const tool = (name, args = {}, trigger = 'Reply') =>
      tx((db) => executeTool(db, b, id, null, name, args, trigger))
    await t.test(
      'agent tool is scoped, document resend remains a draft, edit is versioned',
      async () => {
        await assert.rejects(tool('change_recipient', { address: 'nobody@example.invalid' }))
        await assert.rejects(
          tool('create_email_draft', {
            kind: 'Reminder',
            body: 'Please pay',
            subject: 'Reminder',
            reason: 'Overdue',
            recipient: 'other@example.invalid',
          }),
        )
        const docs = await tool('find_invoice_document')
        assert.equal(docs[0].id, doc)
        const draft = await tool('create_email_draft', {
          kind: 'Document',
          body: 'Please find the requested invoice attached.',
          subject: 'Invoice copy',
          reason: 'Original requested.',
        })
        approval = draft.draft
        assert.equal((await call(c, 'get', '/invoices/' + id)).body.emails.length, 0)
        assert.equal(
          (await call(other, 'post', '/approvals/' + approval + '/approve', { version: 1 })).status,
          404,
        )
        assert.equal(
          (
            await call(c, 'patch', '/approvals/' + approval + '/draft', {
              subject: 'Requested invoice',
              body: 'Attached is the original.',
              version: 1,
            })
          ).status,
          200,
        )
        assert.equal(
          (await call(c, 'post', '/approvals/' + approval + '/approve', { version: 1 })).status,
          409,
        )
        const r = await call(c, 'post', '/approvals/' + approval + '/approve', { version: 2 })
        assert.equal(r.status, 409)
        assert.equal((await call(c, 'get', '/invoices/' + id)).body.emails.length, 0)
      },
    )
    await t.test(
      'inbound deduplication and disconnected AI preserve buyer message and review',
      async () => {
        const v = {
          address: sampleRow(0).email,
          subject: 'Re: invoice',
          body: 'We have paid.',
          messageId: randomUUID(),
          transport: 'Gmail',
        }
        assert.ok(await tx((db) => persistIncoming(db, b, id, v)))
        assert.equal(await tx((db) => persistIncoming(db, b, id, v)), null)
        const reply = await call(c, 'post', '/inbox/' + id + '/reply', {
          body: 'We paid by bank transfer. Please check.',
        })
        assert.equal(reply.status, 404)
        await analyzePending(b)
        assert.equal((await call(c, 'get', '/invoices/' + id)).body.outstanding, '100.00')
      },
    )
    await t.test(
      'multi-intent tools persist promise, claim, dispute; balances are untouched',
      async () => {
        await tool('save_payment_commitment', {
          amount: '40.00',
          promised_on: shiftDate(today(), -1),
        })
        await tool('create_dispute_review', { reason: 'Quantity on line two differs.' })
        await tool('request_payment_verification', { reason: 'Buyer claims a transfer.' })
        let detail = (await call(c, 'get', '/invoices/' + id)).body
        assert.equal(detail.recovery, 'Disputed')
        assert.equal(detail.outstanding, '100.00')
        assert.equal(detail.payment_commitments.length, 1)
        await assert.rejects(
          tool('create_email_draft', {
            kind: 'Reminder',
            subject: 'Reminder',
            body: 'Please pay.',
            reason: 'Overdue',
          }),
        )
        await processDue(b)
        await processDue(b)
        detail = (await call(c, 'get', '/invoices/' + id)).body
        assert.equal(detail.followup_tasks.filter((v) => v.kind === 'Missed commitment').length, 1)
      },
    )
    await t.test(
      'verified partial and full payments serialize, reject duplicates and overpayments',
      async () => {
        const base = {
          amount: '30.10',
          method: 'UPI',
          paid_on: today(),
          confirmed: true,
          request_key: randomUUID(),
        }
        const pay = (v) => call(c, 'post', '/invoices/' + id + '/payments', v)
        assert.equal((await pay({ ...base, confirmed: false })).status, 422)
        const first = await pay(base)
        assert.equal(first.body.outstanding, '69.90', first.text)
        assert.equal((await pay(base)).status, 409)
        assert.equal((await pay({ ...base, amount: '100', request_key: randomUUID() })).status, 409)
        const concurrent = await Promise.all(
          [1, 2].map(() => pay({ ...base, amount: '69.90', request_key: randomUUID() })),
        )
        assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 409])
        const i = (await call(c, 'get', '/invoices/' + id)).body
        assert.equal(i.financial, 'Paid')
        assert.equal(i.recovery, 'Closed')
        assert.equal(i.followup_tasks.filter((t) => t.state === 'Pending').length, 0)
        await assert.rejects(tool('schedule_followup', { due: shiftDate(today(), 2) }))
      },
    )
    await t.test(
      'evidence PDF and dashboard use verified ledger and communication records',
      async () => {
        const r = await c.http
          .get('/api/invoices/' + id + '/evidence')
          .buffer(true)
          .parse((res, cb) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => cb(null, Buffer.concat(chunks)))
          })
        assert.equal(r.status, 200)
        const parser = new PDFParse({ data: new Uint8Array(r.body) })
        try {
          const { text } = await parser.getText()
          assert.match(text, /Outstanding INR 0.00/)
          assert.match(text, /Corrected Company/)
          assert.match(text, /We have paid/)
        } finally {
          await parser.destroy()
        }
        const s = await call(c, 'get', '/dashboard/summary')
        assert.equal(s.body.totals.recovered, '100.00')
      },
    )
    await t.test('Demo Mode is isolated, simulated and reversible', async () => {
      const demo = newClient(), otherDemo = newClient()
      const entered = await call(demo, 'post', '/demo/enter', {})
      assert.equal(entered.status, 200, entered.text)
      assert.equal(entered.body.user.demo, true)
      assert.equal(entered.body.user.business, 'Horizon Digital')
      const demoInvoices = await call(demo, 'get', '/invoices')
      assert.equal(demoInvoices.status, 200)
      assert.equal(demoInvoices.body.length, 9)
      assert.notEqual(demoInvoices.body.some((row) => row.id === id), true)
      const seededIdentity = await one(
        'SELECT provider_account_id,provider_payment_id FROM payments WHERE business_id=? ORDER BY id LIMIT 1',
        [entered.body.user.business_id],
      )
      assert.match(seededIdentity.provider_account_id, /^demo-sandbox-/)
      assert.equal((await call(demo, 'get', '/settings/payments')).body.keyHint, '')
      assert.equal((await call(demo, 'post', '/settings/payments/test-connection', {})).status, 403)
      assert.equal((await call(demo, 'post', '/workforce/whatsapp/connect', {})).status, 403)
      assert.equal((await call(demo, 'post', '/invoices/' + id + '/payments', {})).status, 403)
      assert.equal((await call(demo, 'post', '/operations/copilot', { instruction: 'send all invoices to gmail', key: randomUUID() })).status, 403)
      const workflow = await call(demo, 'post', '/demo/workflow', {})
      assert.equal(workflow.status, 200, workflow.text)
      assert.match(workflow.body.summary, /simulated|demo/i)
      const simulated = await one('SELECT COUNT(*) n FROM emails WHERE business_id=? AND transport=\'Simulated\'', [entered.body.user.business_id])
      assert.ok(Number(simulated.n) >= 1)
      const demo2 = await call(otherDemo, 'post', '/demo/enter', {})
      assert.equal(demo2.status, 200, demo2.text)
      assert.notEqual(demo2.body.user.business_id, entered.body.user.business_id)
      const secondIdentity = await one(
        'SELECT provider_account_id,provider_payment_id FROM payments WHERE business_id=? ORDER BY id LIMIT 1',
        [demo2.body.user.business_id],
      )
      assert.notEqual(secondIdentity.provider_account_id, seededIdentity.provider_account_id)
      assert.notEqual(secondIdentity.provider_payment_id, seededIdentity.provider_payment_id)
      assert.equal((await call(otherDemo, 'get', '/invoices/' + demoInvoices.body[0].id)).status, 404)
      const oldEmail = await one('SELECT u.email FROM users u JOIN businesses b ON b.user_id=u.id WHERE b.id=?', [entered.body.user.business_id])
      const reset = await call(demo, 'post', '/demo/reset', {})
      assert.equal(reset.status, 200, reset.text)
      assert.notEqual(reset.body.user.business_id, entered.body.user.business_id)
      const newEmail = await one('SELECT u.email FROM users u JOIN businesses b ON b.user_id=u.id WHERE b.id=?', [reset.body.user.business_id])
      assert.notEqual(newEmail.email, oldEmail.email)
      assert.equal(await one('SELECT id FROM businesses WHERE id=?', [entered.body.user.business_id]), undefined)
      assert.equal((await call(demo, 'get', '/invoices/' + demoInvoices.body[0].id)).status, 404)
      assert.equal((await call(c, 'get', '/invoices/' + id)).status, 200)
      assert.equal((await call(demo, 'post', '/demo/exit', {})).status, 200)
      assert.equal((await call(demo, 'get', '/invoices')).status, 401)
      await call(otherDemo, 'post', '/demo/exit', {})
    })
    await t.test('password change and session logout/login', async () => {
      const newPassword = 'Replaced318407'
      assert.equal(
        (
          await call(c, 'post', '/auth/change-password', {
            current: input.password,
            password: newPassword,
          })
        ).status,
        200,
      )
      await call(c, 'post', '/auth/logout', {})
      assert.equal((await call(c, 'get', '/invoices')).status, 401)
      await call(c, 'get', '/auth/me')
      assert.equal(
        (await call(c, 'post', '/auth/login', { email: input.email, password: input.password }))
          .status,
        401,
      )
      assert.equal(
        (await call(c, 'post', '/auth/login', { email: input.email, password: newPassword }))
          .status,
        200,
      )
    })
  } finally {
    for (const user of owners) await query('DELETE FROM users WHERE id=?', [user])
    await pool.end()
  }
})
