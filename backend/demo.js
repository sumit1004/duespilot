import { Router } from 'express'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { env, one, query, tx, requireThat, exclusive } from './db.js'
import { workspace } from './workspace.js'
import { today, shiftDate, cents, decimal } from './domain.js'
import { demoProviderAccount, demoProviderPaymentId, demoExternalReference } from './demoIdentity.js'

const COOKIE = 'duespilot.demo.sid'
const BUSINESS_NAME = 'Horizon Digital'
const DEMO_EMAIL_DOMAIN = 'demo.duespilot.invalid'
const router = Router()
const enterLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demo access is temporarily limited. Try again shortly.' },
})
const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demo resets are temporarily limited. Try again shortly.' },
})

const config = () => ({
  ttlMinutes: Math.max(5, Math.min(120, Number(env.DEMO_SESSION_TTL_MINUTES) || 30)),
  maxActive: Math.max(1, Math.min(100, Number(env.DEMO_MAX_ACTIVE_SESSIONS) || 25)),
  maxRequests: Math.max(30, Math.min(1000, Number(env.DEMO_MAX_REQUESTS) || 300)),
})
const hash = (value) => createHash('sha256').update(String(value)).digest('hex')
const cookieValue = (req) => {
  const raw = String(req.headers.cookie || '')
    .split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(COOKIE + '='))
  return raw ? decodeURIComponent(raw.slice(COOKIE.length + 1)) : ''
}
function setCookie(res, value, maxAge) {
  const secure = env.COOKIE_SECURE === 'true' ? '; Secure' : ''
  res.append(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(value)}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${secure}`,
  )
}
function clearCookie(res) {
  setCookie(res, '', 0)
}
function ttlDate(minutes = config().ttlMinutes) {
  return new Date(Date.now() + minutes * 60000).toISOString().slice(0, 19).replace('T', ' ')
}
function demoDisabled() {
  return String(env.DEMO_MODE_ENABLED || 'true').toLowerCase() === 'false'
}
function demoProfile(row, csrf) {
  return {
    user: {
      id: 0,
      name: 'Demo Visitor',
      email: 'demo@' + DEMO_EMAIL_DOMAIN,
      business_id: row.business_id,
      business: row.name || BUSINESS_NAME,
      demo: true,
      timezone: 'Asia/Kolkata',
    },
    csrf,
    demoMode: true,
  }
}

async function cleanupExpired() {
  const expired = await query(
    'SELECT business_id FROM demo_sessions WHERE expires_at<=UTC_TIMESTAMP()',
  )
  for (const row of expired) {
    await deleteDemoBusiness(row.business_id)
  }
}

async function deleteDemoBusiness(businessId, db = undefined) {
  await query(
    'DELETE u FROM users u JOIN businesses b ON b.user_id=u.id WHERE b.id=? AND b.demo=1',
    [businessId],
    db,
  )
}

export async function demoSessionMiddleware(req, _res, next) {
  const token = cookieValue(req)
  if (!token) return next()
  try {
    const row = await one(
      `SELECT d.token_hash,d.business_id,d.csrf,d.request_count,b.name
       FROM demo_sessions d JOIN businesses b ON b.id=d.business_id
       WHERE d.token_hash=? AND b.demo=1 AND d.expires_at>UTC_TIMESTAMP()`,
      [hash(token)],
    )
    if (!row) return next()
    const cleanupAction = req.path === '/demo/exit' || req.path === '/demo/reset'
    if (Number(row.request_count) >= config().maxRequests && !cleanupAction) {
      return next(Object.assign(new Error('Demo session request limit reached. Reset the demo to continue.'), { status: 429, expose: true }))
    }
    if (!cleanupAction) {
      const updated = await query(
        'UPDATE demo_sessions SET request_count=request_count+1,last_seen_at=UTC_TIMESTAMP() WHERE token_hash=? AND request_count<? AND expires_at>UTC_TIMESTAMP()',
        [row.token_hash, config().maxRequests],
      )
      if (!updated.affectedRows)
        return next(Object.assign(new Error('Demo session request limit reached. Reset the demo to continue.'), { status: 429, expose: true }))
    }
    req.demo = true
    req.b = row.business_id
    req.demoSession = { token, tokenHash: row.token_hash, businessId: row.business_id, name: row.name }
    req.session = { demo: true, b: row.business_id, csrf: row.csrf }
    return next()
  } catch (e) {
    return next(e)
  }
}

export function requireDemo(req) {
  requireThat(Boolean(req.demo && req.demoSession?.businessId === req.b), 401, 'Demo session expired.')
}

async function seedDemo(db, token) {
  const owner = await workspace(db, {
    name: 'Demo Visitor',
    business: BUSINESS_NAME,
    email: `visitor-${token.slice(0, 18)}-${randomUUID().slice(0, 8)}@${DEMO_EMAIL_DOMAIN}`,
    hash: randomBytes(32).toString('hex'),
    demo: true,
  })
  const b = owner.b
  const day = today()
  const prior = (n) => shiftDate(day, -n)
  const future = (n) => shiftDate(day, n)
  await query(
    `UPDATE business_settings SET recovery_mode='manual',autopilot_paused=0,tone='Professional',language='English'
     WHERE business_id=?`,
    [b],
    db,
  )
  await query(
    `INSERT INTO payment_settings(business_id,connection_status,default_invoice_environment)
     VALUES(?,'Demo Mode — disabled','live')
     ON DUPLICATE KEY UPDATE connection_status=VALUES(connection_status),default_invoice_environment='live'`,
    [b],
    db,
  )
  await query(
    `INSERT INTO workforce_settings(business_id,autopilot,paused,channel,timezone,wa_web_enabled,wa_web_status)
     VALUES(?,?,?,'manual','Asia/Kolkata',0,'disconnected')`,
    [b, 0, 0],
    db,
  )
  await query(
    `INSERT INTO ops_config(business_id,office,radius_m,accuracy_m) VALUES(?,?,100,50)
     ON DUPLICATE KEY UPDATE office=VALUES(office),radius_m=VALUES(radius_m),accuracy_m=VALUES(accuracy_m)`,
    [b, 'Horizon Digital Demo Office'],
    db,
  )
  await query(
    `INSERT INTO ops_attendance_settings(business_id,enabled,checkin,checkout,retention_days)
     VALUES(?,0,'09:00','18:00',30) ON DUPLICATE KEY UPDATE enabled=0`,
    [b],
    db,
  )

  const buyers = [
    ['Northstar Studio', 'northstar@buyer.example.invalid', '+15550101001'],
    ['Blue Fern Labs', 'bluefern@buyer.example.invalid', '+15550101002'],
    ['Cedar & Finch', 'cedarfinch@buyer.example.invalid', '+15550101003'],
    ['Juniper Market', 'juniper@buyer.example.invalid', '+15550101004'],
    ['Atlas Learning', 'atlas@buyer.example.invalid', '+15550101005'],
    ['Meadow Foods', 'meadow@buyer.example.invalid', '+15550101006'],
    ['Kindred Works', 'kindred@buyer.example.invalid', '+15550101007'],
    ['Saffron House', 'saffron@buyer.example.invalid', '+15550101008'],
    ['Brightline Goods', 'brightline@buyer.example.invalid', '+15550101009'],
  ]
  const invoiceData = [
    ['HD-INV-001', prior(42), prior(20), '1200.00', '1200.00', 'Paid in full at onboarding.'],
    ['HD-INV-002', prior(32), prior(12), '1850.00', '500.00', 'Partial payment recorded.'],
    ['HD-INV-003', prior(28), prior(14), '3200.00', '0.00', 'Overdue invoice selected for the demo recovery workflow.'],
    ['HD-INV-004', prior(6), future(8), '4750.00', '0.00', 'Upcoming project milestone.'],
    ['HD-INV-005', prior(45), prior(25), '2600.00', '0.00', 'Paid through a simulated settlement event.'],
    ['HD-INV-006', prior(38), prior(18), '8900.00', '1000.00', 'Partial payment and a promised follow-up.'],
    ['HD-INV-007', prior(24), prior(5), '1500.00', '0.00', 'Buyer requested clarification about scope.'],
    ['HD-INV-008', prior(18), prior(2), '7300.00', '0.00', 'Settled after a synthetic payment event.'],
    ['HD-INV-009', prior(4), future(14), '4100.00', '0.00', 'Future due date.'],
  ]
  const invoiceIds = []
  for (let i = 0; i < buyers.length; i++) {
    const buyer = await query(
      'INSERT INTO buyers(business_id,name,email,phone,whatsapp_consent,preferred_channel) VALUES(?,?,?,?,0,\'gmail\')',
      [b, ...buyers[i]],
      db,
    )
    const inv = invoiceData[i]
    const created = await query(
      'INSERT INTO invoices(business_id,buyer_id,number,issued,due,total,opening_paid,notes,is_test) VALUES(?,?,?,?,?,?,?,?,0)',
      [b, buyer.insertId, inv[0], inv[1], inv[2], inv[3], inv[4], inv[5]],
      db,
    )
    invoiceIds.push(created.insertId)
  }
  const providerAccountId = demoProviderAccount(b)
  const seedPayment = async (invoiceId, amount, date, ref) => {
    const providerPaymentId = demoProviderPaymentId(b, ref)
    const externalRef = demoExternalReference(b, ref)
    const payment = await query(
      `INSERT INTO payments(business_id,invoice_id,amount,currency,paid_on,method,payment_source,status,reference,
       provider_payment_id,provider_account_id,provider_mode,is_test,verification_source,verified_at,request_key)
       VALUES(?,?,?,'INR',?,'UPI','Demo','Verified',?,?,?,?,1,'Demo seed',UTC_TIMESTAMP(),?)`,
      [b, invoiceId, amount, date, externalRef, providerPaymentId, providerAccountId, 'demo', 'demo-seed-' + externalRef],
      db,
    )
    await query(
      `INSERT INTO payment_reconciliations(business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
       provider_payment_id,external_ref,amount,status,summary,details,resolved_at)
       VALUES(?,?,?,'Payment','demo',?,'demo',?,?,?,'Reconciled',?,?,UTC_TIMESTAMP())`,
      [b, invoiceId, payment.insertId, providerAccountId, providerPaymentId, externalRef, amount, `Simulated demo settlement ${ref}.`, JSON.stringify({ demo: true })],
      db,
    )
  }
  await seedPayment(invoiceIds[1], '600.00', prior(8), 'DEMO-PAY-002')
  await seedPayment(invoiceIds[4], '2600.00', prior(9), 'DEMO-PAY-005')
  await seedPayment(invoiceIds[5], '2500.00', prior(6), 'DEMO-PAY-006')
  await seedPayment(invoiceIds[7], '7300.00', prior(3), 'DEMO-PAY-008')

  await query(
    'INSERT INTO payment_commitments(business_id,invoice_id,amount,promised_on,state) VALUES(?,?,?,?,' +
      "'Promised')",
    [b, invoiceIds[5], '3000.00', future(4)],
    db,
  )
  await query(
    'INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,state,task_key) VALUES(?,?,?, ?,?,\'Pending\',?)',
    [b, invoiceIds[5], 'Commitment', future(5), 'Check the promised INR 3000.00 receipt.', 'demo-commitment'],
    db,
  )
  await query(
    'INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,state,task_key) VALUES(?,?,?, ?,?,\'Pending\',?)',
    [b, invoiceIds[6], 'Dispute', day, 'Buyer asked for clarification on the delivered scope.', 'demo-dispute'],
    db,
  )
  await query(
    'INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,state,task_key) VALUES(?,?,?, ?,?,\'Pending\',?)',
    [b, invoiceIds[2], 'Reminder', day, 'Review eligibility for the overdue recovery scenario.', 'next-reminder'],
    db,
  )

  const seededMessages = [
    [invoiceIds[1], 'Incoming', 'northstar@buyer.example.invalid', 'Re: HD-INV-002', 'Could you confirm the remaining balance?', 'demo-mail-002-in'],
    [invoiceIds[6], 'Incoming', 'juniper@buyer.example.invalid', 'Question about HD-INV-007', 'The delivered scope seems different from our brief. Please clarify.', 'demo-mail-007-in'],
    [invoiceIds[1], 'Outgoing', 'northstar@buyer.example.invalid', 'Reminder: HD-INV-002', 'This is a simulated reminder for the Horizon Digital demo workspace.', 'demo-mail-002-out'],
  ]
  for (const [invoiceId, direction, address, subject, body, messageId] of seededMessages) {
    await query(
      `INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,normalized_body,message_id,
       analysis,processing_status,processing_source,is_read,provider_status)
       VALUES(?,?,?,\'Simulated\',?,?,?,?,?,\'Done\',\'Processed\',\'Demo\',1,\'Simulated\')`,
      [b, invoiceId, direction, address, subject, body, body, messageId],
      db,
    )
  }
  await query(
    `INSERT INTO approvals(business_id,invoice_id,kind,address,subject,body,reason,balance,transport,channel,delivery_mode,
     processing_source,policy_decision,policy_reason,state)
     VALUES(?,?,\'Reminder\',?,?,?, ?,?,\'Simulated\',\'gmail\',\'Manual\',\'Demo\',\'require_approval\',\'Demo sample draft — never sent.\',\'Pending\')`,
    [b, invoiceIds[5], 'meadow@buyer.example.invalid', 'Reminder: HD-INV-006', 'A simulated owner-review reminder for the overdue invoice.', 'Demo sample draft', '5400.00'],
    db,
  )
  const run = await query(
    `INSERT INTO agent_runs(business_id,invoice_id,trigger_name,state,summary,processing_source,model)
     VALUES(?,?,\'Demo seed\',\'Completed\',\'Synthetic recovery context loaded for evaluation.\',\'Demo\',\'deterministic-demo\')`,
    [b, invoiceIds[2]],
    db,
  )
  await query(
    'INSERT INTO agent_actions(business_id,invoice_id,run_id,tool,arguments,result,summary) VALUES(?,?,?,\'record_agent_activity\',?,?,?)',
    [b, invoiceIds[2], run.insertId, JSON.stringify({ demo: true }), JSON.stringify({ seeded: true }), 'Demo workspace seeded with a synthetic overdue recovery scenario.'],
    db,
  )

  const workers = [
    ['HD-W01', 'Maya Chen', '+15550201001', 'maya@horizon.example.invalid', 'Design', 'Lead Designer', 7200000, 5, 'English'],
    ['HD-W02', 'Arjun Rao', '+15550201002', 'arjun@horizon.example.invalid', 'Engineering', 'Engineer', 8800000, 7, 'English'],
    ['HD-W03', 'Leila Brooks', '+15550201003', 'leila@horizon.example.invalid', 'Operations', 'Operations Lead', 6500000, 10, 'English'],
    ['HD-W04', 'Noah Patel', '+15550201004', 'noah@horizon.example.invalid', 'Sales', 'Account Manager', 5900000, 12, 'English'],
    ['HD-W05', 'Iris Morgan', '+15550201005', 'iris@horizon.example.invalid', 'Support', 'Customer Specialist', 5200000, 15, 'English'],
    ['HD-W06', 'Kabir Shah', '+15550201006', 'kabir@horizon.example.invalid', 'Finance', 'Finance Analyst', 6100000, 18, 'English'],
  ]
  const workerIds = []
  for (const w of workers) {
    const created = await query(
      `INSERT INTO workforce_workers(code,name,mobile,email,department,designation,joined,salary_paise,pay_day,language,consent,active,business_id)
       VALUES(?,?,?,?,?,?,?, ?,?, ?,1,1,?)`,
      [w[0], w[1], w[2], w[3], w[4], w[5], prior(120), w[6], w[7], w[8], b],
      db,
    )
    workerIds.push(created.insertId)
  }
  const period = day.slice(0, 7)
  for (let i = 0; i < workerIds.length; i++) {
    await query(
      'INSERT INTO workforce_payroll(business_id,worker_id,period,amount,paid,due) VALUES(?,?,?,?,?,?)',
      [b, workerIds[i], period, workers[i][6], i === 0 ? workers[i][6] : i === 1 ? 3000000 : 0, shiftDate(period + '-01', Math.min(20, workers[i][7] - 1))],
      db,
    )
  }
  const taskRows = [
    [workerIds[0], 'Approve brand handoff', 'Review the synthetic brand handoff checklist.', 100, 'Completed'],
    [workerIds[1], 'Prepare release notes', 'Draft release notes for the next demo sprint.', 70, 'Submitted'],
    [workerIds[2], 'Review vendor list', 'Check the fictional vendor list for missing fields.', 25, 'Assigned'],
  ]
  for (const [workerId, title, description, progress, state] of taskRows) {
    await query(
      'INSERT INTO ops_tasks(business_id,worker_id,request_key,title,description,deadline,priority,remind,state,progress) VALUES(?,?,?,?,?,?,\'Normal\',1,?,?)',
      [b, workerId, randomUUID(), title, description, future(3), state, progress],
      db,
    )
  }
  for (const [idx, workerId] of [workerIds[0], workerIds[1], workerIds[2]].entries()) {
    await query(
      'INSERT INTO ops_attendance(business_id,worker_id,token_hash,action,origin,expires,distance_m,accuracy_m,confirmed,local_day) VALUES(?,?,?,\'in\',\'demo-simulated\',UTC_TIMESTAMP(),0,0,UTC_TIMESTAMP(),?)',
      [b, workerId, hash(`demo-attendance-${b}-${idx}`), day],
      db,
    )
  }
  await query(
    'INSERT INTO ops_cash(business_id,kind,amount,day,note) VALUES(?,?,?, ?,?),(?,?,?, ?,?),(?,?,?, ?,?)',
    [b, 'snapshot', '185000.00', day, 'Synthetic opening cash snapshot', b, 'income', '32000.00', prior(2), 'Synthetic customer receipts', b, 'expense', '14500.00', prior(1), 'Synthetic operating expenses'],
    db,
  )
  await query(
    `INSERT INTO workforce_notifications(business_id,request_key,title,template,body,channel,rule_name,run_at)
     VALUES(?,?,\'Demo notification\',\'general\',?,\'manual\',\'demo\',UTC_TIMESTAMP())`,
    [b, 'demo-notification', 'Demo simulation — no worker message was sent.'],
    db,
  )
  const notification = await one('SELECT id FROM workforce_notifications WHERE business_id=? AND request_key=?', [b, 'demo-notification'], db)
  await query(
    `INSERT INTO workforce_notification_recipients(business_id,notification_id,worker_id,destination,body,language,state,next_at,detail)
     VALUES(?,?,?,? ,?,'English','Manual send required',UTC_TIMESTAMP(),?)`,
    [b, notification.id, workerIds[0], workers[0][2], 'Demo simulation — no worker message was sent.', 'Demo mode blocks provider delivery.'],
    db,
  )
  await query('INSERT INTO workforce_activity(business_id,description) VALUES(?,?)', [b, 'Demo workspace loaded with six synthetic workers and sample payroll.'], db)
  await query('INSERT INTO ops_events(business_id,event_key,kind,detail) VALUES(?,\'demo:seed\',\'Demo workspace\',?)', [b, 'Synthetic records are isolated to this demo session.'], db)
  return { user: owner.user, b }
}

export async function demoProfileForBusiness(businessId, csrf) {
  const row = await one('SELECT id business_id,name FROM businesses WHERE id=? AND demo=1', [businessId])
  requireThat(row, 401, 'Demo session expired.')
  return demoProfile(row, csrf)
}

async function createSession(token, csrf) {
  return tx(async (db) => {
    const owner = await seedDemo(db, token)
    await query(
      'INSERT INTO demo_sessions(token_hash,business_id,csrf,expires_at) VALUES(?,?,?,?)',
      [hash(token), owner.b, csrf, ttlDate()],
      db,
    )
    return owner.b
  })
}

router.post('/enter', enterLimit, async (_req, res) => {
  requireThat(!demoDisabled(), 404, 'Demo Mode is disabled.')
  const session = await exclusive('duespilot:demo-entry', async () => {
    await cleanupExpired()
    const active = await one('SELECT COUNT(*) n FROM demo_sessions WHERE expires_at>UTC_TIMESTAMP()')
    requireThat(Number(active?.n || 0) < config().maxActive, 429, 'Demo capacity is full. Try again shortly.')
    const token = randomBytes(32).toString('base64url')
    const csrf = randomBytes(32).toString('hex')
    const businessId = await createSession(token, csrf)
    return { token, csrf, businessId }
  })
  const { token, csrf, businessId } = session
  setCookie(res, token, config().ttlMinutes * 60)
  res.json(await demoProfileForBusiness(businessId, csrf))
})

router.post('/exit', async (req, res) => {
  requireDemo(req)
  await deleteDemoBusiness(req.b)
  clearCookie(res)
  res.json({ ok: true, demoMode: false })
})

router.post('/reset', resetLimit, async (req, res) => {
  requireDemo(req)
  const oldBusinessId = req.b
  const token = req.demoSession.token
  const csrf = req.session.csrf
  const businessId = await tx(async (db) => {
    const owner = await seedDemo(db, token)
    await query('UPDATE demo_sessions SET business_id=?,expires_at=?,request_count=0,last_seen_at=UTC_TIMESTAMP() WHERE token_hash=?', [owner.b, ttlDate(), req.demoSession.tokenHash], db)
    await deleteDemoBusiness(oldBusinessId, db)
    return owner.b
  })
  req.b = businessId
  req.demoSession.businessId = businessId
  setCookie(res, req.demoSession.token, config().ttlMinutes * 60)
  res.json(await demoProfileForBusiness(businessId, csrf))
})

router.post('/reply', async (req, res) => {
  requireDemo(req)
  const { simulateBuyerReply } = await import('./demoWorkflow.js')
  res.json(await simulateBuyerReply(req.b))
})

router.post('/workflow', async (req, res) => {
  requireDemo(req)
  const { runDemoWorkflow } = await import('./demoWorkflow.js')
  res.json(await runDemoWorkflow(req.b))
})

export const demoApi = router
export { COOKIE as DEMO_COOKIE_NAME }
