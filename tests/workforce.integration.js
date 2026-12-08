import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import request from 'supertest'
import * as XLSX from 'xlsx'
import { createApp } from '../backend/server.js'
import { query, one, pool, env } from '../backend/db.js'
import { localMinute } from '../backend/workforce/domain.js'
import { deliverOne, tickRules } from '../backend/workforce/service.js'

if (!/_(qa|test)$/.test(process.env.DB_NAME || '')) throw Error('Select a dedicated QA database.')
env.LIVE_EMAIL_ENABLED = 'false'
env.GEMINI_API_KEY = ''
delete env.WORKFORCE_WA_TOKEN
const app = createApp()
async function owner() {
  const client = request.agent(app)
  const {
    body: { csrf },
  } = await client.get('/api/auth/me')
  const user = await client
    .post('/api/auth/signup')
    .set('X-CSRF-Token', csrf)
    .send({
      name: 'Workforce QA',
      business: 'QA Workforce',
      email: randomUUID() + '@example.invalid',
      password: 'StrongPassword99!',
      confirm: 'StrongPassword99!',
    })
  assert.equal(user.status, 201, user.text)
  const call = (method, path) =>
    client[method]('/api/workforce' + path).set('X-CSRF-Token', user.body.csrf)
  return { call, b: user.body.user.business_id, id: user.body.user.id }
}
test('Workforce owner workflows in isolated MySQL workspaces', async (t) => {
  let a, other, ids, w, summary
  try {
    a = await owner()
    other = await owner()
    const get = async () => {
      const r = await a.call('get', '/')
      assert.equal(r.status, 200, r.text)
      return r.body
    }
    const post = async (p, v, status = 201) => {
      const r = await a.call('post', p).send(v)
      assert.equal(r.status, status, r.text)
      return r.body
    }
    const patch = async (p, v) => {
      const r = await a.call('patch', p).send(v)
      assert.equal(r.status, 200, r.text)
    }
    const states = async (id) =>
      query(
        'SELECT state,body FROM workforce_notification_recipients WHERE business_id=? AND notification_id=? ORDER BY id',
        [a.b, id],
      )
    const compose = (ids, more = {}) => ({
      title: 'QA meeting',
      template: 'meeting',
      body: 'Hello {name} at {company}',
      ids,
      channel: 'manual',
      key: randomUUID(),
      ...more,
    })
    const policy = async (updates) => {
      const s = (await get()).settings
      for (const k of [
        'autopilot',
        'paused',
        'welcome',
        'meeting',
        'deadline',
        'salary_notice',
        'owner_notice',
      ])
        s[k] = !!s[k]
      await patch('/settings', { ...s, ...updates })
    }
    const drain = async () => {
      for (let i = 0; i < 100; i++) if (!(await deliverOne(undefined, a.b))) return
      assert.fail('Queue did not drain')
    }
    await t.test(
      'six-row Excel import, manual worker, atomic duplicates and tenant isolation',
      async () => {
        assert.equal((await request(app).get('/api/workforce')).status, 401)
        const book = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(
          book,
          XLSX.utils.aoa_to_sheet([
            [
              'Full name',
              'Worker ID',
              'Mobile number',
              'Email address',
              'Department',
              'Monthly salary',
              'Notification consent',
            ],
            ...Array.from({ length: 6 }, (_, i) => [
              'QA Worker ' + i,
              'QA0' + i,
              '+1202555010' + i,
              'qa' + i + '@example.invalid',
              'Design',
              '100.11',
              'Yes',
            ]),
          ]),
          'Team',
        )
        const r = await a
          .call('post', '/preview')
          .attach('file', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'team.xlsx')
        assert.equal(r.status, 200, r.text)
        assert.equal(r.body.rows.length, 6)
        assert.ok(r.body.rows.every((v) => !v.error))
        const rows = r.body.rows.map((v) => v.row)
        await post('/import', { rows })
        await post('/import', { rows: [{ name: 'Rollback only' }, rows[2]] }, 422)
        await post('/workers', { name: 'Manual QA' })
        summary = await get()
        assert.equal(summary.workers.length, 7)
        w = summary.workers.find((w) => w.code === 'QA00')
        ids = summary.workers.filter((w) => w.consent).map((w) => w.id)
        assert.equal((await other.call('get', '/')).body.workers.length, 0)
        assert.equal(
          (await other.call('patch', '/workers/' + w.id).send({ ...w, active: false })).status,
          404,
        )
        await patch('/workers/' + w.id, { ...w, designation: 'Lead', active: false })
        assert.equal((await get()).metrics.active, 6)
        await patch('/workers/' + w.id, { ...w, active: true })
      },
    )
    await t.test(
      'per-recipient queues, single/selected/all, idempotency, revocation, pause and manual handoff',
      async () => {
        const v = compose([w.id])
        const r = await post('/notifications', v)
        assert.equal(r.count, 1)
        assert.ok((await post('/notifications', v)).duplicate)
        const some = await post('/notifications', compose(ids.slice(0, 2)))
        assert.equal(some.count, 2)
        const all = await post('/notifications', compose(ids))
        assert.equal(all.count, 6)
        await policy({ paused: true })
        assert.equal(await deliverOne(undefined, a.b), false)
        await policy({ paused: false })
        await patch('/workers/' + w.id, { ...w, consent: false })
        await drain()
        assert.equal((await states(r.id))[0].state, 'Cancelled')
        assert.equal(
          (await states(all.id)).filter((x) => x.state === 'Manual send required').length,
          5,
        )
        const ready = (await get()).deliveries.find((x) => x.state === 'Manual send required')
        assert.match(
          (await post('/deliveries/' + ready.id + '/manual', {}, 200)).url,
          /^https:\/\/wa\.me\/120255501/,
        )
        assert.equal(
          (await other.call('post', '/deliveries/' + ready.id + '/manual').send({})).status,
          409,
        )
        await patch('/workers/' + w.id, { ...w, consent: true })
      },
    )
    await t.test(
      'monthly snapshots, exact partial/full verified amounts, references and individual confirmation',
      async () => {
        await policy({ autopilot: true, channel: 'manual', owner_notice: false })
        const beforePay = await get()
        assert.equal(beforePay.metrics.payrollGenerated, false)
        assert.equal(beforePay.metrics.generated, '0')
        assert.equal(beforePay.metrics.pending, '0')
        assert.equal(beforePay.metrics.upcoming, '60066')
        assert.equal((await post('/payroll', {}, 200)).count, 6)
        assert.equal((await post('/payroll', {}, 200)).count, 0)
        const genPay = await get()
        assert.equal(genPay.metrics.payrollGenerated, true)
        assert.equal(genPay.metrics.generated, '60066')
        assert.equal(genPay.metrics.upcoming, '0')
        const p = genPay.ledger.find((x) => x.worker_id === w.id)
        assert.equal(String(p.amount), '10011')
        await patch('/workers/' + w.id, { ...w, salary: '101.22' })
        await post('/payroll', {}, 200)
        const v = {
          date: localMinute('Asia/Kolkata').slice(0, 10),
          reference: 'QA-VERIFIED-A',
          amount: '30.09',
          verified: true,
        }
        const path = '/payroll/' + p.id + '/payment'
        await post(path, { ...v, verified: false }, 422)
        await post(path, v)
        await post(path, v, 409)
        await post(path, { ...v, reference: 'QA-OVER', amount: '70.03' }, 422)
        await post(path, { ...v, reference: 'QA-VERIFIED-B', amount: '70.02' })
        const s = await get()
        assert.equal(s.metrics.paid, '10011')
        assert.equal(s.metrics.pending, '50055')
        assert.equal(
          s.deliveries.filter((x) => x.title === 'Salary payment confirmation' && x.name === w.name)
            .length,
          2,
        )
        const ai = await post(
          '/assistant',
          { instruction: "Show this month's pending salaries", key: randomUUID() },
          200,
        )
        assert.match(ai.summary, /500\.55/)
        await drain()
      },
    )
    await t.test(
      'provider acknowledgements, uncertain SMTP, safe retries and signed WhatsApp receipts',
      async () => {
        // Test-only transports. All addresses are reserved fixtures and no network send is made.
        env.LIVE_EMAIL_ENABLED = 'true'
        const prior = [env.EMAIL_USER, env.EMAIL_APP_PASSWORD]
        env.EMAIL_USER = 'qa-workforce@example.invalid'
        env.EMAIL_APP_PASSWORD = 'qa-only'
        await query('UPDATE businesses SET mailbox=? WHERE id=?', [env.EMAIL_USER, a.b])
        try {
          const sent = await post('/notifications', compose([w.id], { channel: 'email' }))
          let calls = 0
          await Promise.all(
            [1, 2].map(() =>
              deliverOne(async () => {
                calls++
                return 'qa-smtp-message-id'
              }, a.b),
            ),
          )
          assert.equal(calls, 1)
          assert.equal((await states(sent.id))[0].state, 'Submitted')
          const unclear = await post('/notifications', compose([w.id], { channel: 'email' }))
          await deliverOne(async () => {
            throw Error('connection lost')
          }, a.b)
          assert.equal((await states(unclear.id))[0].state, 'Delivery uncertain')
          assert.equal(await deliverOne(undefined, a.b), false)
          const retry = await post('/notifications', compose([w.id], { channel: 'email' }))
          await deliverOne(async () => {
            throw Object.assign(Error('temporary rejection'), { responseCode: 450 })
          }, a.b)
          assert.equal((await states(retry.id))[0].state, 'Queued')
          assert.equal(await deliverOne(undefined, a.b), false)
          await query(
            'UPDATE workforce_notification_recipients SET next_at=UTC_TIMESTAMP() WHERE notification_id=?',
            [retry.id],
          )
          await deliverOne(async () => {
            throw Object.assign(Error('recipient rejected'), { responseCode: 550 })
          }, a.b)
          assert.equal((await states(retry.id))[0].state, 'Failed')
          Object.assign(env, {
            WORKFORCE_WA_BUSINESS_ID: String(a.b),
            WORKFORCE_WA_TOKEN: 'qa',
            WORKFORCE_WA_PHONE_ID: '12345',
            WORKFORCE_WA_VERSION: 'v1.0',
            WORKFORCE_WA_APP_SECRET: 'qa-signing-only',
          })
          const wa = await post('/notifications', compose([w.id], { channel: 'cloud', body: '' }))
          await deliverOne(async () => 'qa-cloud-message-id', a.b)
          const callback = async (status, signed = true) => {
            const data = JSON.stringify({
              entry: [
                {
                  changes: [
                    {
                      value: {
                        metadata: { phone_number_id: '12345' },
                        statuses: [{ id: 'qa-cloud-message-id', status }],
                      },
                    },
                  ],
                },
              ],
            })
            return request(app)
              .post('/api/webhooks/workforce-whatsapp')
              .set('Content-Type', 'application/json')
              .set(
                'X-Hub-Signature-256',
                signed
                  ? 'sha256=' + createHmac('sha256', 'qa-signing-only').update(data).digest('hex')
                  : 'invalid',
              )
              .send(data)
          }
          assert.equal((await callback('delivered', false)).status, 403)
          assert.equal((await callback('sent')).status, 200)
          assert.equal((await states(wa.id))[0].state, 'Sent')
          await callback('delivered')
          await callback('sent')
          assert.equal((await states(wa.id))[0].state, 'Delivered')
          assert.equal((await callback('read')).status, 200)
          await callback('delivered')
          assert.equal((await states(wa.id))[0].state, 'Read')
        } finally {
          env.LIVE_EMAIL_ENABLED = 'false'
          ;[env.EMAIL_USER, env.EMAIL_APP_PASSWORD] = prior
          delete env.WORKFORCE_WA_TOKEN
        }
      },
    )
    await t.test(
      'scheduled occurrence survives fresh process, pauses at due time and releases only once',
      async () => {
        const at = localMinute('Asia/Kolkata', new Date(Date.now() + 120000))
        const v = compose([w.id], { at, frequency: 'daily' })
        await post('/notifications', v)
        assert.ok((await post('/notifications', v)).duplicate)
        await policy({ autopilot: false })
        const before = await get()
        assert.equal(before.reminders.length, 1)
        const future = before.deliveries.find((x) => x.state === 'Scheduled')
        assert.ok(future)
        // Advance the due clock without changing the source schedule or sending a live message.
        const rem = before.reminders[0],
          now = localMinute('Asia/Kolkata')
        const path = '/reminders/' + rem.id
        const moved = localMinute('Asia/Kolkata', new Date(Date.now() + 240000))
        const edit = { previous: at, previousFrequency: 'daily', at: moved, frequency: 'weekly' }
        assert.equal((await other.call('patch', path).send(edit)).status, 409)
        await patch(path, edit)
        assert.equal((await get()).reminders[0].next_local, moved)
        assert.equal((await a.call('patch', path).send(edit)).status, 409)
        await patch(path, { previous: moved, previousFrequency: 'weekly', at, frequency: 'daily' })
        await query('UPDATE workforce_reminders SET next_local=? WHERE business_id=? AND id=?', [
          now,
          a.b,
          rem.id,
        ])
        await query(
          'UPDATE workforce_notifications SET request_key=? WHERE business_id=? AND request_key=?',
          ['reminder:' + rem.id + ':' + now, a.b, 'reminder:' + rem.id + ':' + at],
        )
        await tickRules(a.b)
        assert.equal((await get()).deliveries.find((x) => x.id === future.id).state, 'Scheduled')
        await policy({ autopilot: true })
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            "import {tickRules,deliverOne} from './backend/workforce/service.js';import {pool} from './backend/db.js';const b=Number(process.argv[1]);await tickRules(b);await deliverOne(undefined,b);await pool.end()",
            String(a.b),
          ],
          { windowsHide: true, timeout: 30000 },
        )
        await tickRules(a.b)
        assert.equal(await deliverOne(undefined, a.b), false)
        const after = await get()
        assert.equal(after.deliveries.find((x) => x.id === future.id).state, 'Manual send required')
        assert.equal(after.deliveries.filter((x) => x.state === 'Scheduled').length, 1)
        await post('/reminders/' + rem.id + '/cancel', {}, 200)
        assert.equal((await get()).reminders.length, 0)
      },
    )
    await t.test(
      'WhatsApp Cloud API connect, disconnect, reconnect, test send, Meta error surfacing, and safe failure retry',
      async () => {
        const origFetch = globalThis.fetch
        let failMode = false
        const calls = []
        globalThis.fetch = async (url, opts = {}) => {
          const u = String(url)
          if (!u.startsWith('https://graph.facebook.com/')) return origFetch(url, opts)
          calls.push({ url: u, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null })
          if ((opts.method || 'GET') === 'GET') {
            if (failMode) {
              return new Response(
                JSON.stringify({ error: { message: 'Invalid OAuth access token.', code: 190 } }),
                { status: 401, headers: { 'Content-Type': 'application/json' } },
              )
            }
            return new Response(
              JSON.stringify({
                display_phone_number: '+91 98765 00000',
                verified_name: 'QA Business WhatsApp',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          }
          if (failMode) {
            return new Response(
              JSON.stringify({
                error: {
                  message: 'Recipient phone number not in allowed list',
                  code: 131030,
                  error_data: { details: 'Add recipient under Meta API Setup' },
                },
              }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            )
          }
          return new Response(
            JSON.stringify({ messages: [{ id: 'wamid.test.' + calls.length }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        try {
          failMode = true
          const badConn = await a.call('post', '/whatsapp/connect').send({
            phone_id: '555123456789',
            token: 'EAA-invalid-secret-token',
            version: 'v21.0',
          })
          assert.equal(badConn.status, 401)
          const errState = await get()
          assert.equal(errState.providers.cloud, false)
          assert.match(errState.providers.whatsapp.lastError, /Meta #190/)

          failMode = false
          const goodConn = await post(
            '/whatsapp/connect',
            {
              phone_id: '555123456789',
              token: 'EAA-super-secret-token-9876',
              version: 'v21.0',
              template_prefix: 'duespilot_',
              verify_token: 'qa-vtok-1',
              app_secret: 'qa-ws-secret-1',
            },
            200,
          )
          assert.equal(goodConn.whatsapp.cloudConnected, true)
          assert.equal(goodConn.whatsapp.displayNumber, '+91 98765 00000')
          assert.equal(goodConn.whatsapp.tokenHint, '••••9876')
          assert.equal(JSON.stringify(goodConn).includes('EAA-super-secret-token-9876'), false)
          assert.equal(JSON.stringify(await get()).includes('EAA-super-secret-token-9876'), false)

          const testSend = await post(
            '/whatsapp/test',
            { worker_id: w.id, template_name: 'hello_world', language_code: 'en_US' },
            200,
          )
          assert.match(testSend.messageId, /^wamid\.test\./)

          await post('/whatsapp/disconnect', { clearCredentials: false }, 200)
          const discState = await get()
          assert.equal(discState.providers.cloud, false)
          assert.equal(discState.providers.whatsapp.disconnected, true)
          assert.equal(discState.providers.whatsapp.cloudConfigured, true)
          const blockedSend = await a
            .call('post', '/notifications')
            .send(compose([w.id], { channel: 'cloud', body: '' }))
          assert.equal(blockedSend.status, 409)
          assert.match(blockedSend.body.error, /disconnected/i)

          await post('/whatsapp/reconnect', {}, 200)
          assert.equal((await get()).providers.cloud, true)

          failMode = true
          const camp = await post('/notifications', compose([w.id], { channel: 'cloud', body: '' }))
          await drain()
          const afterFail = await get()
          const failedRec = afterFail.campaigns.find((c) => c.id === camp.id).recipients[0]
          assert.equal(failedRec.state, 'Failed')
          assert.match(failedRec.detail, /Meta #131030/)
          assert.equal(afterFail.campaigns.find((c) => c.id === camp.id).counts.failed, 1)

          failMode = false
          await post('/deliveries/' + failedRec.id + '/retry', {}, 200)
          await drain()
          const afterRetry = await get()
          const retriedRec = afterRetry.campaigns.find((c) => c.id === camp.id).recipients[0]
          assert.equal(retriedRec.state, 'Submitted')
          assert.match(retriedRec.provider_id, /^wamid\.test\./)
          assert.equal(
            (await a.call('post', '/deliveries/' + failedRec.id + '/retry').send({})).status,
            409,
          )
        } finally {
          globalThis.fetch = origFetch
        }
      },
    )
    await t.test(
      'WhatsApp Web QR session lifecycle, attachments, individual/multi send, ack statuses, pause/resume & isolation',
      async () => {
        const { EventEmitter } = await import('node:events')
        const { setWhatsAppWebFactory, getSessionStatus, setRetryDelaysForTest, initSession } = await import(
          '../backend/workforce/whatsappWeb.js'
        )
        const { reconcilePausedWhatsAppJobs } = await import('../backend/workforce/service.js')
        const { cleanupExpiredWorkforceAttachments } = await import(
          '../backend/workforce/attachments.js'
        )

        const clients = new Map()
        const sentMessages = []
        setWhatsAppWebFactory((bid) => {
          const client = new EventEmitter()
          client.info = { pushname: 'Owner Test Phone', wid: { user: '919876543210' } }
          client.destroyed = false
          client.loggedOut = false
          client.initialize = async () => {
            client.emit('qr', 'MOCK_WA_QR_PAYLOAD_' + bid)
          }
          client.getNumberId = async (digits) =>
            digits === '12025550199' ? null : { _serialized: `${digits}@c.us` }
          client.sendMessage = async (chatId, content, opts = {}) => {
            const msgId = `true_${chatId}_MSG_${sentMessages.length + 1}`
            sentMessages.push({ bid, chatId, content, opts, msgId })
            return { id: { _serialized: msgId } }
          }
          client.logout = async () => {
            client.loggedOut = true
          }
          client.destroy = async () => {
            client.destroyed = true
          }
          clients.set(bid, client)
          return client
        })

        try {
          // 1. Disconnected state blocks send clearly without falling back to Gmail
          const disc = await get()
          assert.equal(disc.whatsapp.connected, false)
          const blocked = await a
            .call('post', '/notifications')
            .send(compose([w.id], { channel: 'whatsapp_web' }))
          assert.equal(blocked.status, 409)
          assert.match(blocked.body.error, /Connect WhatsApp/i)

          // 2. Concurrent connect calls initialize once and produce real QR data URL
          const [c1, c2] = await Promise.all([
            post('/whatsapp/connect', {}, 200),
            post('/whatsapp/connect', {}, 200),
          ])
          assert.ok(['initializing', 'qr_ready'].includes(c1.whatsapp.status))
          assert.ok(['initializing', 'qr_ready'].includes(c2.whatsapp.status))
          let qrRes = await a.call('get', '/whatsapp/qr')
          for (let tries = 0; tries < 30 && qrRes.body.status !== 'qr_ready'; tries++) {
            await new Promise((r) => setTimeout(r, 30))
            qrRes = await a.call('get', '/whatsapp/qr')
          }
          assert.equal(qrRes.status, 200)
          assert.equal(qrRes.body.status, 'qr_ready')
          assert.match(qrRes.body.qrDataUrl, /^data:image\/png;base64,/)

          // 3. Authenticating -> Ready confirms connected account & number
          const cli = clients.get(a.b)
          cli.emit('authenticated')
          assert.equal((await get()).whatsapp.connected, false)
          assert.equal((await get()).whatsapp.status, 'authenticating')
          cli.emit('ready')
          await new Promise((r) => setTimeout(r, 40))
          const readyState = await get()
          assert.equal(readyState.whatsapp.connected, true)
          assert.equal(readyState.whatsapp.accountName, 'Owner Test Phone')
          assert.equal(readyState.whatsapp.phoneNumber, '+919876543210')
          assert.equal((await other.call('get', '/whatsapp/status')).body.connected, false)

          // 4. Upload PNG image & PDF document; delete unused works cleanly; cross-workspace isolated
          const pngUp = await a
            .call('post', '/attachments')
            .attach('file', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]), 'flyer.png')
          assert.equal(pngUp.status, 201, pngUp.text)
          const pdfUp = await a
            .call('post', '/attachments')
            .attach('file', Buffer.from('%PDF-1.4\nhello\n%%EOF'), 'roster.pdf')
          assert.equal(pdfUp.status, 201, pdfUp.text)
          const tempUp = await a
            .call('post', '/attachments')
            .attach('file', Buffer.from('%PDF-1.4\ntemp\n%%EOF'), 'temp.pdf')
          assert.equal(tempUp.status, 201)
          assert.equal((await a.call('delete', '/attachments/' + tempUp.body.id)).status, 200)

          // Cross-workspace attachment ID rejected
          assert.equal(
            (
              await other
                .call('post', '/notifications')
                .send({ ...compose(ids.slice(0, 1)), channel: 'whatsapp_web', attachment_id: pdfUp.body.id })
            ).status,
            422,
          )

          // Confidential bulk payroll document blocked for multi-worker send
          const secretDoc = await a
            .call('post', '/attachments')
            .attach('file', Buffer.from('%PDF-1.4\npayroll\n%%EOF'), 'payroll_ledger_dec.pdf')
          assert.equal(secretDoc.status, 201)
          const blockedConfidential = await a
            .call('post', '/notifications')
            .send(compose(ids.slice(0, 2), { channel: 'whatsapp_web', attachment_id: secretDoc.body.id }))
          assert.equal(blockedConfidential.status, 422)

          // 5. Individual text + Image + Multi-worker PDF notifications deliver through whatsapp_web
          const camp1 = await post(
            '/notifications',
            compose([w.id], { channel: 'whatsapp_web', attachment_id: pngUp.body.id }),
          )
          const camp2 = await post(
            '/notifications',
            compose(ids.slice(0, 2), { channel: 'whatsapp_web', attachment_id: pdfUp.body.id }),
          )
          await drain()
          assert.equal(sentMessages.length, 3)
          assert.equal(sentMessages[0].opts.caption.includes('QA Workforce'), true)
          assert.equal(sentMessages[0].opts.sendMediaAsDocument, undefined)
          assert.equal(sentMessages[1].opts.sendMediaAsDocument, true)

          // 6. Real message_ack updates Submitted -> Sent -> Delivered -> Read
          const firstMsgId = sentMessages[0].msgId
          assert.equal((await states(camp1.id))[0].state, 'Submitted')
          cli.emit('message_ack', { id: { _serialized: firstMsgId } }, 1)
          await new Promise((r) => setTimeout(r, 30))
          assert.equal((await states(camp1.id))[0].state, 'Sent')
          cli.emit('message_ack', { id: { _serialized: firstMsgId } }, 2)
          await new Promise((r) => setTimeout(r, 30))
          assert.equal((await states(camp1.id))[0].state, 'Delivered')
          cli.emit('message_ack', { id: { _serialized: firstMsgId } }, 3)
          await new Promise((r) => setTimeout(r, 30))
          assert.equal((await states(camp1.id))[0].state, 'Read')

          // 7. Disconnect pauses queued jobs, and reconnect resumes non-expired jobs cleanly
          const campPaused = await post('/notifications', compose([w.id], { channel: 'whatsapp_web' }))
          await post('/whatsapp/disconnect', {}, 200)
          assert.equal((await get()).whatsapp.connected, false)
          await drain()
          assert.equal((await states(campPaused.id))[0].state, 'Paused')

          await post('/whatsapp/connect', {}, 200)
          clients.get(a.b).emit('ready')
          await new Promise((r) => setTimeout(r, 40))
          await reconcilePausedWhatsAppJobs(a.b)
          await drain()
          assert.equal((await states(campPaused.id))[0].state, 'Submitted')
          await post('/whatsapp/disconnect', {}, 200)
          assert.equal((await getSessionStatus(a.b)).connected, false)
          await cleanupExpiredWorkforceAttachments()

          // 8. Concurrent init deduplication, timeout cleanup + bounded retry -> ready recovery & explicit reset
          setRetryDelaysForTest([25, 50, 100])
          let createdCount = 0
          let destroyedClients = 0
          setWhatsAppWebFactory((bid) => {
            createdCount++
            const attemptNum = createdCount
            const c = new EventEmitter()
            c.info = { pushname: 'Recovered Phone', wid: { user: '919876543210' } }
            c.initialize = async () => {
              if (attemptNum === 1) {
                throw new Error('Waiting failed: 120000ms exceeded')
              }
              await new Promise((r) => setTimeout(r, 30))
              c.emit('authenticated')
              c.emit('ready')
            }
            c.logout = async () => {}
            c.destroy = async () => {
              destroyedClients++
            }
            clients.set(bid, c)
            return c
          })

          // Concurrent double-click triggers only ONE client creation, destroys failed attempt #1, schedules bounded retry, then reaches ready -> Connected
          const [r1, r2] = await Promise.all([initSession(a.b), initSession(a.b)])
          assert.equal(createdCount, 1)
          assert.equal(destroyedClients, 1)
          assert.equal(r1.status, 'reconnecting')
          assert.equal(r2.status, 'reconnecting')
          assert.equal(r1.statusLabel, 'Reconnecting')

          let recoveredSt = null
          for (let i = 0; i < 30; i++) {
            recoveredSt = await getSessionStatus(a.b)
            if (recoveredSt.connected) break
            await new Promise((r) => setTimeout(r, 25))
          }
          assert.equal(recoveredSt.connected, true)
          assert.equal(recoveredSt.statusLabel, 'Connected')
          assert.equal(createdCount, 2)

          // Explicit POST /whatsapp/reset cleans current client & resets cleanly
          const resetRes = await post('/whatsapp/reset', {}, 200)
          assert.equal(resetRes.ok, true)
          assert.equal(resetRes.whatsapp.connected, true)
          assert.ok(destroyedClients >= 2)
          await post('/whatsapp/disconnect', {}, 200)

          // 9. Non-blocking POST /whatsapp/connect surfaces exact lifecycle states during slow load
          let releaseSlowInit
          setWhatsAppWebFactory((bid) => {
            const c = new EventEmitter()
            c.info = { pushname: 'Lifecycle Phone', wid: { user: '919876543211' } }
            c.initialize = () =>
              new Promise((resolve) => {
                releaseSlowInit = resolve
              })
            c.logout = async () => {}
            c.destroy = async () => {
              releaseSlowInit?.()
            }
            clients.set(bid, c)
            return c
          })
          const t0 = Date.now()
          const slowStart = await post('/whatsapp/connect', {}, 200)
          assert.ok(Date.now() - t0 < 1500, 'POST /whatsapp/connect must return without blocking UI')
          assert.equal(slowStart.whatsapp.status, 'initializing')
          assert.equal(slowStart.whatsapp.statusLabel, 'Starting browser')

          const slowCli = clients.get(a.b)
          slowCli.emit('loading_screen', 65, 'Loading chats')
          let st = await a.call('get', '/whatsapp/status')
          assert.equal(st.body.status, 'loading')
          assert.equal(st.body.statusLabel, 'Loading WhatsApp Web')

          slowCli.emit('change_state', 'UNPAIRED')
          st = await a.call('get', '/whatsapp/status')
          assert.equal(st.body.status, 'waiting_qr')
          assert.equal(st.body.statusLabel, 'Waiting for QR')

          slowCli.emit('qr', 'mock-qr-payload-slow-lifecycle')
          await new Promise((r) => setTimeout(r, 40))
          st = await a.call('get', '/whatsapp/status')
          assert.equal(st.body.status, 'qr_ready')
          assert.equal(st.body.statusLabel, 'Scan QR')
          assert.match(st.body.qrDataUrl, /^data:image\/png;base64,/)

          releaseSlowInit?.()
          await post('/whatsapp/disconnect', {}, 200)
        } finally {
          setRetryDelaysForTest(null)
          setWhatsAppWebFactory(null)
        }
      },
    )
    await t.test('worker deletion is scoped by business and removes worker cleanly', async () => {
      await post('/workers', {
        code: 'DEL-1',
        name: 'Temp Worker',
        mobile: '+919876540099',
        department: 'Ops',
        designation: 'Helper',
        salary: '12000',
        pay_day: 5,
        language: 'English',
        consent: true,
        active: true,
      })
      const created = (await get()).workers.find((x) => x.code === 'DEL-1')
      assert.ok(created)
      assert.equal((await other.call('delete', '/workers/' + created.id)).status, 404)
      const res = await a.call('delete', '/workers/' + created.id)
      assert.equal(res.status, 200)
      assert.equal(res.body.deleted, true)
      assert.equal((await get()).workers.some((x) => x.id === created.id), false)
      assert.equal((await a.call('delete', '/workers/' + created.id)).status, 404)
    })
  } finally {
    for (const o of [a, other]) if (o) await query('DELETE FROM users WHERE id=?', [o.id])
    await pool.end()
  }
})
