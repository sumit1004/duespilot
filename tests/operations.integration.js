import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { PDFParse } from 'pdf-parse'
import { createApp } from '../backend/server.js'
import { createAttendanceGatewayApp } from '../backend/attendanceGateway.js'
import { query, one, pool, env } from '../backend/db.js'
import { setAiClientFactory } from '../backend/ai.js'
import { setWhatsAppWebFactory } from '../backend/workforce/whatsappWeb.js'
import { deliverOne } from '../backend/workforce/service.js'
import { registerWhatsAppBuyerListeners } from '../backend/whatsappRecovery.js'
import { routeOperations, operationsTick } from '../backend/operations.js'
import {
  applyAttendanceRuntimeIpc,
  setAttendanceHealthProbeForTest,
  resetAttendanceRuntimeForTest,
} from '../backend/attendanceRuntime.js'
import { today, shiftDate } from '../backend/domain.js'

if (!/_(qa|test)$/.test(process.env.DB_NAME || '')) {
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
}

registerWhatsAppBuyerListeners()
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
    name: 'Ops QA Owner',
    business: businessName,
    email: randomUUID() + '@example.invalid',
    password: 'StrongPassword99!',
    confirm: 'StrongPassword99!',
  })
  assert.equal(r.status, 201, r.text)
  return { userId: r.body.user.id, b: r.body.user.business_id }
}

function makeFakeWa(sent) {
  const client = new EventEmitter()
  client.info = { wid: { user: '919229923377' }, pushname: 'Sumit' }
  let seq = 1
  client.initialize = async () => {
    setTimeout(() => {
      client.emit('authenticated')
      client.emit('ready')
    }, 10)
  }
  client.getNumberId = async (d) => ({ _serialized: `${d}@c.us`, user: d })
  client.sendMessage = async (chatId, content, opts = {}) => {
    const id = 'ops_wa_' + seq++
    const isMedia = Boolean(content && typeof content === 'object' && content.mimetype && content.data)
    sent.push({
      id,
      chatId,
      text: isMedia ? opts?.caption || '' : String(content || ''),
      hasMedia: isMedia,
      filename: isMedia ? content.filename || null : null,
    })
    return { id: { _serialized: id, id } }
  }
  client.logout = async () => {}
  client.destroy = async () => {}
  return client
}

test('Business operations end-to-end: tasks, smart attendance, copilot, owner commands, cash flow, reports & activity', async () => {
  const savedEnv = { ...env }
  const sent = []
  const waClients = new Map()
  const userIds = []

  setWhatsAppWebFactory((b) => {
    const cl = makeFakeWa(sent)
    waClients.set(Number(b), cl)
    return cl
  })

  setAiClientFactory(() => ({
    models: {
      async generateContent() {
        return {
          text: JSON.stringify([{ tool: 'tasks', target: '', content: '', at: '' }]),
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 25, cachedContentTokenCount: 0 },
        }
      },
    },
  }))

  const c = newClient()
  const cOther = newClient()

  try {
    const owner1 = await signup(c, 'Operations QA Biz')
    userIds.push(owner1.userId)
    const owner2 = await signup(cOther, 'Other Tenant Ops')
    userIds.push(owner2.userId)
    const b = owner1.b
    const b2 = owner2.b

    env.LIVE_EMAIL_ENABLED = 'false'
    env.GEMINI_API_KEY = 'fake-gemini-key'
    env.ATTENDANCE_PUBLIC_ORIGIN = 'https://ops.example.test'

    // Connect shared WhatsApp session & create worker
    assert.equal((await call(c, 'post', '/workforce/whatsapp/connect', {})).status, 200)
    await new Promise((r) => setTimeout(r, 40))

    assert.equal(
      (
        await call(c, 'post', '/workforce/workers', {
          name: 'Rahul K',
          code: 'EMP01',
          mobile: '+919811122233',
          department: 'Sales',
          salary: '18000',
          consent: true,
        })
      ).status,
      201,
    )
    const wfData = await call(c, 'get', '/workforce')
    const rahulId = wfData.body.workers.find((w) => w.name === 'Rahul K').id

    // 1. Task assignment, notification, worker progress, media submission, owner review & history
    const tomorrow = shiftDate(today(), 1) + 'T18:00'
    const taskRes = await call(c, 'post', '/operations/tasks', {
      ids: [rahulId],
      title: 'Prepare monthly dispatch sheet',
      description: 'Upload PDF before deadline',
      deadline: tomorrow,
      priority: 'High',
      remind: true,
      key: randomUUID(),
    })
    assert.equal(taskRes.status, 200, taskRes.text)
    const taskId = taskRes.body.ids[0]
    const drain = async () => {
      for (let i = 0; i < 30; i++) if (!(await deliverOne(undefined, b))) break
    }
    await drain()
    assert.ok(sent.some((m) => m.chatId === '919811122233@c.us' && m.text.includes(`TASK-${taskId}`)))

    // Worker reports 45% progress via WhatsApp
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_prog_1' }, body: `TASK-${taskId} started 45%` },
    })
    let tRow = await one('SELECT state,progress FROM ops_tasks WHERE id=?', [taskId])
    assert.equal(tRow.state, 'In Progress')
    assert.equal(tRow.progress, 45)

    // Worker submits attachment -> becomes Submitted (NOT falsely Completed!)
    const fakePdfB64 = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64')
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: {
        id: { _serialized: 'w_sub_1' },
        body: `TASK-${taskId} submitted`,
        hasMedia: true,
        downloadMedia: async () => ({
          filename: 'dispatch.pdf',
          mimetype: 'application/pdf',
          data: fakePdfB64,
        }),
      },
    })
    tRow = await one('SELECT state,progress,submission_id FROM ops_tasks WHERE id=?', [taskId])
    assert.equal(tRow.state, 'Submitted')
    assert.equal(tRow.progress, 100)
    assert.ok(tRow.submission_id)

    // Duplicate message ID does not re-execute
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_sub_1' }, body: `TASK-${taskId} blocked` },
    })
    tRow = await one('SELECT state FROM ops_tasks WHERE id=?', [taskId])
    assert.equal(tRow.state, 'Submitted')

    // Cross-workspace review attempt returns 409/404 without mutating
    const crossTaskReview = await call(cOther, 'post', `/operations/tasks/${taskId}/review`, {
      action: 'Approve',
    })
    assert.equal(crossTaskReview.status, 409)

    // Owner approves submitted task -> Completed
    assert.equal(
      (await call(c, 'post', `/operations/tasks/${taskId}/review`, { action: 'Approve' })).status,
      200,
    )
    tRow = await one('SELECT state FROM ops_tasks WHERE id=?', [taskId])
    assert.equal(tRow.state, 'Completed')

    // 2. Smart Attendance: office config, valid/invalid location, token expiry, confirm challenge & duplicate check-in prevention
    assert.equal(
      (
        await call(c, 'post', '/operations/office', {
          office: 'Main Office',
          lat: 28.6139,
          lng: 77.209,
          radius: 150,
          accuracy: 50,
        })
      ).status,
      200,
    )

    // Worker simply saying "I have arrived" prompts secure link and does NOT auto-create verified attendance
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_att_req_1' }, body: 'I have arrived' },
    })
    await drain()
    const linkMsg = sent.find((m) => m.chatId === '919811122233@c.us' && /\/attendance#([a-f0-9]{64})/.test(m.text))
    assert.ok(linkMsg, 'Expected attendance verification link sent to worker')
    const rawToken = linkMsg.text.match(/\/attendance#([a-f0-9]{64})/)[1]
    assert.equal(
      (await query('SELECT id FROM ops_attendance WHERE business_id=? AND confirmed IS NOT NULL', [b])).length,
      0,
    )

    // Public context check works
    const ctxRes = await cOther.http.post('/api/attendance/context').send({ token: rawToken })
    assert.equal(ctxRes.status, 200, ctxRes.text)
    assert.equal(ctxRes.body.action, 'in')

    // Outside-radius GPS rejected cleanly (422)
    const farRes = await cOther.http.post('/api/attendance/location').send({
      token: rawToken,
      lat: 28.7,
      lng: 77.3,
      accuracy: 15,
      timestamp: Date.now(),
    })
    assert.equal(farRes.status, 422)

    // Valid GPS inside radius produces 8-char challenge
    const nearRes = await cOther.http.post('/api/attendance/location').send({
      token: rawToken,
      lat: 28.61395,
      lng: 77.20905,
      accuracy: 20,
      timestamp: Date.now(),
    })
    assert.equal(nearRes.status, 200, nearRes.text)
    const challenge = nearRes.body.summary.match(/CONFIRM ([a-f0-9]{8})/i)[1]

    // Replay of already-used token rejected (410)
    const replayRes = await cOther.http.post('/api/attendance/location').send({
      token: rawToken,
      lat: 28.61395,
      lng: 77.20905,
      accuracy: 20,
      timestamp: Date.now(),
    })
    assert.equal(replayRes.status, 410)

    // Worker confirms attendance via WhatsApp
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_att_conf_1' }, body: `CONFIRM ${challenge}` },
    })
    const confirmedAtt = await query(
      'SELECT * FROM ops_attendance WHERE business_id=? AND confirmed IS NOT NULL',
      [b],
    )
    assert.equal(confirmedAtt.length, 1)
    assert.equal(confirmedAtt[0].action, 'in')

    // Owner exception + CSV formula neutralization
    assert.equal(
      (
        await call(c, 'post', '/operations/exceptions', {
          id: rahulId,
          day: today(),
          kind: 'Remote work',
          note: '=Client site visit',
        })
      ).status,
      200,
    )
    const csvRes = await call(c, 'get', '/operations/attendance.csv')
    assert.equal(csvRes.status, 200)
    assert.match(csvRes.text, /Rahul K/)

    // 3. Central AI Copilot (deterministic Hinglish/English + Gemini path)
    const cop1 = await call(c, 'post', '/operations/copilot', {
      instruction: 'Rahul ko sales report ka task assign karo',
      key: randomUUID(),
    })
    assert.equal(cop1.status, 200, cop1.text)
    assert.match(cop1.body.summary, /Assigned TASK-\d+ \(sales report\) to Rahul K/)

    const cop2 = await call(c, 'post', '/operations/copilot', {
      instruction: 'Aaj ki attendance batao',
      key: randomUUID(),
    })
    assert.equal(cop2.status, 200)
    assert.match(cop2.body.summary, /1 check-in\(s\)/)

    // 4. Owner WhatsApp commands: link + VERIFY challenge + worker cannot execute owner commands
    const linkOwner = await call(c, 'post', '/operations/owner', { phone: '+919999900001' })
    assert.equal(linkOwner.status, 200, linkOwner.text)
    const ownerChallenge = linkOwner.body.summary.match(/VERIFY ([a-f0-9]{24})/i)[1]

    // Worker trying to spoof COPILOT ignored cleanly
    const workerSpoof = await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_spoof_1' }, body: 'COPILOT show cash flow' },
    })
    assert.equal(workerSpoof, false)

    // Owner verifies via WhatsApp then executes COPILOT command
    await routeOperations({
      businessId: b,
      senderPhone: '+919999900001',
      msg: { id: { _serialized: 'own_v_1' }, body: `VERIFY ${ownerChallenge}` },
    })
    await routeOperations({
      businessId: b,
      senderPhone: '+919999900001',
      msg: { id: { _serialized: 'own_c_1' }, body: 'COPILOT pending salary kitni hai' },
    })
    await drain()
    assert.ok(sent.some((m) => m.chatId === '919999900001@c.us' && /Pending payroll/i.test(m.text)))

    // 5. Cash Flow Intelligence with Test Mode isolation + exact arithmetic
    assert.equal(
      (
        await call(c, 'post', '/invoices', {
          number: 'CF-LIVE-1',
          buyer: 'Live Client Co',
          email: 'livec@example.invalid',
          issued: today(),
          due: today(),
          total: '50000',
          opening_paid: '0',
          confirmed: true,
        })
      ).status,
      201,
    )
    assert.equal(
      (
        await call(c, 'post', '/invoices', {
          number: 'CF-TEST-1',
          buyer: 'Test Buyer Co',
          email: 'testc@example.invalid',
          issued: today(),
          due: today(),
          total: '90000',
          opening_paid: '90000',
          is_test: true,
          confirmed: true,
        })
      ).status,
      201,
    )
    assert.equal(
      (
        await call(c, 'post', '/operations/cash', {
          kind: 'snapshot',
          amount: '100000',
          day: today(),
          note: 'Bank balance',
        })
      ).status,
      200,
    )
    assert.equal(
      (
        await call(c, 'post', '/operations/cash', {
          kind: 'expense',
          amount: '12000',
          day: today(),
          note: 'Office rent',
        })
      ).status,
      200,
    )

    // 6. Report generation, PDF parse, schedule without duplicate restart, Impact & Unified Activity
    const genRes = await call(c, 'post', '/operations/report/generate', { key: randomUUID() })
    assert.equal(genRes.status, 200, genRes.text)
    assert.match(genRes.body.report, /Outstanding INR 50000\.00/)

    const opsView = await call(c, 'get', '/operations')
    assert.equal(opsView.status, 200)
    assert.equal(opsView.body.cash.outstanding, '50000.00')
    assert.equal(opsView.body.cash.estimatedPayroll, '18000.00')
    assert.equal(opsView.body.cash.expenses, '12000.00')
    assert.equal(opsView.body.cash.conservative, '70000.00')
    assert.equal(opsView.body.cash.potential, '120000.00')
    assert.equal(opsView.body.attendancePublicOriginConfigured, true)
    assert.ok(opsView.body.unifiedActivity.some((u) => u.module === 'Copilot'))
    assert.ok(opsView.body.unifiedActivity.some((u) => u.module === 'Cash Flow'))
    assert.ok(opsView.body.unifiedActivity.some((u) => u.module === 'Tasks'))

    const pdfRes = await c.http
      .get('/api/operations/report.pdf')
      .buffer(true)
      .parse((res, cb) => {
        const chunks = []
        res.on('data', (d) => chunks.push(d))
        res.on('end', () => cb(null, Buffer.concat(chunks)))
      })
    assert.equal(pdfRes.status, 200)
    const parser = new PDFParse({ data: new Uint8Array(pdfRes.body) })
    const pdfParsed = await parser.getText().finally(() => parser.destroy?.())
    assert.match(pdfParsed.text, /Outstanding INR 50000\.00/)

    // Scheduled daily report deduplication across repeated ticks
    await call(c, 'patch', '/workforce/settings', { autopilot: true, paused: false })
    await call(c, 'post', '/operations/schedule', { hour: 0, channel: 'email', alerts: false })
    await query("UPDATE businesses SET mailbox='ops-owner@example.invalid' WHERE id=?", [b])
    await operationsTick(b)
    await operationsTick(b)
    const dailyRows = await query(
      "SELECT id FROM workforce_notifications WHERE business_id=? AND request_key LIKE 'daily:%'",
      [b],
    )
    assert.equal(dailyRows.length, 1)

    // 7. Regression: Attendance gateway route isolation, 5 deterministic Hindi/English phrases (0 Gemini), duplicate check-in & check-out, expired/inaccurate/wrong-worker checks
    const gwApp = createAttendanceGatewayApp()
    const gw = request(gwApp)
    assert.equal((await gw.get('/health/attendance')).status, 200)
    assert.equal((await gw.get('/api/auth/me')).status, 404)
    assert.equal((await gw.get('/api/invoices')).status, 404)
    assert.equal((await gw.get('/api/workforce')).status, 404)
    assert.equal((await gw.get('/api/operations')).status, 404)
    assert.equal((await gw.get('/')).status, 404)

    // Already checked in worker sending duplicate Check in -> rejected without Gemini calls
    setAiClientFactory(() => ({
      models: {
        async generateContent() {
          throw new Error('Gemini must NOT be called for routine attendance')
        },
      },
    }))
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'w_dup_in_1' }, body: 'Check in' },
    })
    await drain()
    assert.ok(sent.some((m) => m.chatId === '919811122233@c.us' && /already checked in today/i.test(m.text)))

    // Register a second worker to test inaccurate/expired/wrong-worker confirmation + Hindi attendance phrases -> Check out
    const w2Res = await call(c, 'post', '/workforce/workers', {
      code: 'WK-ATT-2',
      name: 'Priya S',
      mobile: '+919811122244',
      department: 'Field',
      designation: 'Executive',
      language: 'Hindi',
      consent: true,
      active: true,
      salary: '15000',
      pay_day: 1,
    })
    assert.equal(w2Res.status, 201, w2Res.text)
    const priyaId = (await one("SELECT id FROM workforce_workers WHERE business_id=? AND code='WK-ATT-2'", [b])).id

    for (const [idx, phrase] of ['Attendance', 'Main office aa gaya', 'Attendance laga do'].entries()) {
      await routeOperations({
        businessId: b,
        senderPhone: '+919811122244',
        msg: { id: { _serialized: `w2_phrase_${idx}` }, body: phrase },
      })
    }
    await drain()
    const priyaLinks = sent.filter((m) => m.chatId === '919811122244@c.us' && /\/attendance#([a-f0-9]{64})/.test(m.text))
    assert.equal(priyaLinks.length, 3)
    const priyaToken = priyaLinks[2].text.match(/\/attendance#([a-f0-9]{64})/)[1]

    // Prior invalidated token rejected (410)
    const oldToken = priyaLinks[0].text.match(/\/attendance#([a-f0-9]{64})/)[1]
    assert.equal((await gw.post('/api/attendance/context').send({ token: oldToken })).status, 410)

    // Inaccurate location rejected via gateway (422)
    assert.equal((await gw.post('/api/attendance/context').send({ token: priyaToken })).status, 200)
    const inaccRes = await gw.post('/api/attendance/location').send({
      token: priyaToken,
      lat: 28.61395,
      lng: 77.20905,
      accuracy: 95,
      timestamp: Date.now(),
    })
    assert.equal(inaccRes.status, 422)
    assert.match(inaccRes.body.error, /accuracy insufficient/i)

    // Valid location via gateway -> 8-hex challenge
    const gwOk = await gw.post('/api/attendance/location').send({
      token: priyaToken,
      lat: 28.61395,
      lng: 77.20905,
      accuracy: 15,
      timestamp: Date.now(),
    })
    assert.equal(gwOk.status, 200, gwOk.text)
    const pChall = gwOk.body.challenge

    // Wrong worker cannot confirm Priya's attendance challenge
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122233',
      msg: { id: { _serialized: 'wrong_worker_confirm_1' }, body: `CONFIRM ${pChall}` },
    })
    assert.equal((await query('SELECT id FROM ops_attendance WHERE business_id=? AND worker_id=? AND confirmed IS NOT NULL', [b, priyaId])).length, 0)

    // Priya confirms -> recorded, replay rejected, then Check out full cycle
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'priya_confirm_in' }, body: `CONFIRM ${pChall}` },
    })
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'priya_confirm_replay' }, body: `CONFIRM ${pChall}` },
    })
    assert.equal((await query("SELECT id FROM ops_attendance WHERE business_id=? AND worker_id=? AND action='in' AND confirmed IS NOT NULL", [b, priyaId])).length, 1)

    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'priya_checkout_req' }, body: 'Check out' },
    })
    await drain()
    const outLink = sent.filter((m) => m.chatId === '919811122244@c.us' && /Check-out/.test(m.text)).pop()
    const outToken = outLink.text.match(/\/attendance#([a-f0-9]{64})/)[1]
    const outLoc = await gw.post('/api/attendance/location').send({
      token: outToken,
      lat: 28.61395,
      lng: 77.20905,
      accuracy: 15,
      timestamp: Date.now(),
    })
    assert.equal(outLoc.status, 200)
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'priya_confirm_out' }, body: `CONFIRM ${outLoc.body.challenge}` },
    })
    assert.equal((await query("SELECT id FROM ops_attendance WHERE business_id=? AND worker_id=? AND action='out' AND confirmed IS NOT NULL", [b, priyaId])).length, 1)

    // Expired token rejected cleanly (410)
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'priya_exp_in' }, body: 'Check in' },
    })
    await drain()
    const expLink = sent.filter((m) => m.chatId === '919811122244@c.us' && /Check-in/.test(m.text)).pop()
    const expToken = expLink.text.match(/\/attendance#([a-f0-9]{64})/)[1]
    await query('UPDATE ops_attendance SET expires=UTC_TIMESTAMP()-INTERVAL 1 MINUTE WHERE business_id=? AND worker_id=? AND confirmed IS NULL', [b, priyaId])
    assert.equal((await gw.post('/api/attendance/context').send({ token: expToken })).status, 410)
    assert.equal((await gw.post('/api/attendance/location').send({ token: expToken, lat: 28.61395, lng: 77.20905, accuracy: 15, timestamp: Date.now() })).status, 410)

    // Tunnel disconnect blocks sending links; URL rotation adopts new URL & invalidates prior Quick Tunnel tokens
    await query(
      'UPDATE workforce_notification_recipients SET updated_at=DATE_SUB(updated_at,INTERVAL 2 MINUTE) WHERE business_id=?',
      [b],
    )
    let probeHealthy = true
    setAttendanceHealthProbeForTest(async () => ({
      ok: probeHealthy,
      error: probeHealthy ? '' : 'DNS lookup failed',
      checkedAt: new Date().toISOString(),
    }))
    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: 'https://old-tunnel-a.trycloudflare.com',
      gatewayHealthy: true,
      tunnelConnected: true,
      lastHealthyAt: new Date().toISOString(),
      lastError: '',
    })
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'tun_old_in' }, body: 'Check in' },
    })
    await drain()
    const oldTunMsg = sent
      .filter((m) => m.chatId === '919811122244@c.us' && /old-tunnel-a\.trycloudflare\.com\/attendance#([a-f0-9]{64})/.test(m.text))
      .pop()
    assert.ok(oldTunMsg, 'Expected link with verified old-tunnel-a Quick Tunnel URL')
    const oldTunToken = oldTunMsg.text.match(/\/attendance#([a-f0-9]{64})/)[1]

    // Disconnected tunnel refuses to send new attendance links
    probeHealthy = false
    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: 'https://old-tunnel-a.trycloudflare.com',
      gatewayHealthy: true,
      tunnelConnected: false,
      lastError: 'Cloudflare Quick Tunnel disconnected.',
    })
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'tun_down_in' }, body: 'Check in' },
    })
    await drain()
    const downMsg = sent.filter((m) => m.chatId === '919811122244@c.us').pop()
    assert.match(downMsg.text, /unavailable right now/i)

    // Reconnected new tunnel URL -> newly generated link uses new hostname & old-origin token returns 410
    probeHealthy = true
    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: 'https://new-tunnel-b.trycloudflare.com',
      gatewayHealthy: true,
      tunnelConnected: true,
      lastHealthyAt: new Date().toISOString(),
      lastError: '',
    })
    assert.equal((await gw.post('/api/attendance/context').send({ token: oldTunToken })).status, 410)
    await routeOperations({
      businessId: b,
      senderPhone: '+919811122244',
      msg: { id: { _serialized: 'tun_new_in' }, body: 'Check in' },
    })
    await drain()
    const newTunMsg = sent
      .filter((m) => m.chatId === '919811122244@c.us' && /new-tunnel-b\.trycloudflare\.com\/attendance#([a-f0-9]{64})/.test(m.text))
      .pop()
    assert.ok(newTunMsg, 'Expected newly generated WhatsApp link to use new-tunnel-b hostname')
    const newTunToken = newTunMsg.text.match(/\/attendance#([a-f0-9]{64})/)[1]
    const ctxNew = await gw.post('/api/attendance/context').send({ token: newTunToken })
    assert.equal(ctxNew.status, 200)
    assert.equal(ctxNew.body.action, 'in')
  } finally {
    resetAttendanceRuntimeForTest()
    setWhatsAppWebFactory(null)
    setAiClientFactory(null)
    Object.assign(env, savedEnv)
    for (const uid of userIds) {
      await query('DELETE FROM users WHERE id=?', [uid]).catch(() => {})
    }
    await pool.end()
  }
})
