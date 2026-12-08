import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import { tx, query, one, requireThat, exclusive, getWhatsAppLockName } from './db.js'
import { settings, campaign } from './workforce/service.js'
import {
  getAttachmentForBusiness,
  validateAttachmentFile,
  assertAttachmentSafeForRecipients,
} from './workforce/attachments.js'
import { localMinute } from './workforce/domain.js'
import { money, cents, decimal } from './domain.js'
import { callGeminiWithGuards } from './ai.js'
import { processDue } from './jobs.js'
import { makePDF } from './files.js'
import {
  getAttendancePublicOrigin,
  isQuickTunnelOrigin,
  refreshAttendanceRuntime,
  verifyAttendanceReadyForLink,
} from './attendanceRuntime.js'
const hash = (v) => createHash('sha256').update(v).digest('hex')
const api = Router(),
  key = () => randomUUID()
const copilotRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many Copilot requests. Please wait before trying again.' },
})
const invoiceInstruction = /^(?:(?:(?:show|list)\s+)?(?:(?:open|pending|overdue|outstanding)\s+)?invoices|pending invoices dikhao)$/i
const reportInstruction = /^(?:(?:(?:show|generate)\s+)?(?:(?:business|daily)\s+)?(?:report|summary|cash flow|payroll)|daily report generate karo|aaj business ka status batao|aaj ki business report generate karo)$/i
const sumMoney = (...values) => decimal(values.reduce((sum, value) => sum + cents(value ?? 0), 0n))
export function matchDeterministicCopilotInstruction(raw) {
  const text = String(raw || '').trim()
  return { invoice: invoiceInstruction.test(text), report: reportInstruction.test(text) }
}
export default api
async function config(b, db) {
  await query(
    'INSERT INTO ops_config(business_id) VALUES(?) ON DUPLICATE KEY UPDATE business_id=ops_config.business_id',
    [b],
    db,
  )
  return one('SELECT * FROM ops_config WHERE business_id=?', [b], db)
}
async function event(db, b, k, kind, detail, w = null, t = null) {
  return query(
    'INSERT IGNORE INTO ops_events(business_id,event_key,kind,detail,worker_id,task_id) VALUES(?,?,?,?,?,?)',
    [b, k, kind, detail, w, t],
    db,
  )
}
async function message(db, s, w, k, title, body, attachment = null, rule = 'explicit') {
  const r = await campaign(
    db,
    s,
    {
      ids: [w],
      key: k,
      title,
      body,
      template: 'general',
      channel: 'whatsapp_web',
      attachment_id: attachment,
    },
    rule,
    true,
  )
  requireThat(r.id, 409, 'Worker requires an active, consenting WhatsApp contact.')
  return r
}
const taskSchema = z.object({
  title: z.string().trim().min(1).max(150),
  description: z.string().max(2500).default(''),
  ids: z.array(z.number().int().positive()).min(1).max(200),
  deadline: z.string().regex(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/),
  priority: z.enum(['Normal', 'High', 'Low']),
  remind: z.boolean(),
  attachment_id: z.number().int().positive().nullable().optional(),
  key: z.uuid(),
})
async function assign(db, s, raw) {
  const v = taskSchema.parse(raw),
    b = s.business_id
  requireThat(
    !s.paused &&
      z.iso.date().safeParse(v.deadline.slice(0, 10)).success &&
      v.deadline > localMinute(s.timezone),
    422,
    'Release emergency pause and select a future deadline.',
  )
  if (v.attachment_id) {
    const a = await getAttachmentForBusiness(b, v.attachment_id, db)
    requireThat(a, 404, 'Attachment unavailable.')
    assertAttachmentSafeForRecipients(a.name, v.ids.length)
  }
  const ids = []
  for (const w of new Set(v.ids)) {
    const prev = await one(
      'SELECT id FROM ops_tasks WHERE business_id=? AND worker_id=? AND request_key=?',
      [b, w, v.key],
      db,
    )
    if (prev) {
      ids.push(prev.id)
      continue
    }
    const person = await one(
      'SELECT name FROM workforce_workers WHERE business_id=? AND id=? AND active=1 AND consent=1 AND mobile IS NOT NULL',
      [b, w],
      db,
    )
    requireThat(person, 422, 'Select an active consenting worker with a mobile number.')
    const { insertId: id } = await query(
      'INSERT INTO ops_tasks(business_id,worker_id,request_key,title,description,deadline,priority,remind,attachment_id) VALUES(?,?,?,?,?,?,?,?,?)',
      [
        b,
        w,
        v.key,
        v.title,
        v.description,
        v.deadline,
        v.priority,
        v.remind,
        v.attachment_id || null,
      ],
      db,
    )
    ids.push(id)
    await message(
      db,
      s,
      w,
      'task:' + id,
      'Task assignment',
      'Hello ' +
        person.name +
        ', TASK-' +
        id +
        ': ' +
        v.title +
        '\n' +
        v.description +
        '\nDue ' +
        v.deadline +
        ' ' +
        s.timezone +
        ' · ' +
        v.priority +
        '. Reply TASK-' +
        id +
        ' start, blocked, 50%, or submitted.',
      v.attachment_id,
    )
    await event(db, b, 'assign:' + id, 'Assigned', v.title, w, id)
  }
  return { ids }
}
api.post('/tasks', async (req, res) =>
  res.json(await tx(async (db) => assign(db, await settings(req.b, db, true), req.body))),
)
api.post('/tasks/:id/review', async (req, res) => {
  const action = z.enum(['Approve', 'Corrections', 'Cancel']).parse(req.body.action)
  await tx(async (db) => {
    const s = await settings(req.b, db, true)
    const t = await one(
      'SELECT * FROM ops_tasks WHERE business_id=? AND id=? FOR UPDATE',
      [req.b, req.params.id],
      db,
    )
    requireThat(
      t &&
        (action === 'Cancel'
          ? !['Completed', 'Cancelled'].includes(t.state)
          : t.state === 'Submitted'),
      409,
      'Task cannot be reviewed in its current state.',
    )
    const state = { Approve: 'Completed', Corrections: 'In Progress', Cancel: 'Cancelled' }[action]
    await query('UPDATE ops_tasks SET state=? WHERE id=?', [state, t.id], db)
    await event(db, req.b, key(), state, t.title, t.worker_id, t.id)
    const worker = await one(
      'SELECT active,consent,mobile FROM workforce_workers WHERE business_id=? AND id=?',
      [req.b, t.worker_id],
      db,
    )
    if (worker?.active && worker.consent && worker.mobile && !s.paused)
      await message(
        db,
        s,
        t.worker_id,
        'review:' + key(),
        'Task review',
        'TASK-' +
          t.id +
          ' · ' +
          (action === 'Corrections' ? 'The owner requested corrections.' : state),
      )
    await query(
      "UPDATE workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id SET r.state='Cancelled' WHERE r.business_id=? AND n.request_key LIKE ? AND r.state IN ('Queued','Paused','Scheduled')",
      [req.b, 'task-reminder:' + t.id + ':%'],
      db,
    )
  })
  res.json({ ok: true })
})
api.get('/tasks/:id/file/:kind', async (req, res) => {
  const t = await one(
    'SELECT attachment_id,submission_id FROM ops_tasks WHERE business_id=? AND id=?',
    [req.b, req.params.id],
  )
  const a =
    t &&
    (await getAttachmentForBusiness(
      req.b,
      req.params.kind === 'submission' ? t.submission_id : t.attachment_id,
    ))
  requireThat(a, 404, 'File unavailable.')
  res.attachment(a.name).type(a.mime).send(a.data)
})
api.post('/office', async (req, res) => {
  const v = z
    .object({
      office: z.string().trim().min(1).max(100),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      radius: z.number().int().min(10).max(5000),
      accuracy: z.number().int().min(1).max(200),
    })
    .parse(req.body)
  await config(req.b)
  await query(
    'UPDATE ops_config SET office=?,lat=?,lng=?,radius_m=?,accuracy_m=? WHERE business_id=?',
    [v.office, v.lat, v.lng, v.radius, v.accuracy, req.b],
  )
  res.json({ ok: true })
})
export async function locate(req, res) {
  const v = z
    .object({
      token: z.string().regex(/^[a-f0-9]{64}$/),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().positive(),
      timestamp: z.number().int(),
    })
    .parse(req.body)
  const result = await tx(async (db) => {
    const r = await one(
      'SELECT a.*,w.name,c.office,c.lat,c.lng,c.radius_m,c.accuracy_m max_accuracy_m FROM ops_attendance a JOIN workforce_workers w ON w.id=a.worker_id JOIN ops_config c ON c.business_id=a.business_id WHERE a.token_hash=? AND a.expires>UTC_TIMESTAMP() AND a.confirmed IS NULL AND a.challenge IS NULL AND w.active=1 AND w.consent=1 FOR UPDATE',
      [hash(v.token)],
      db,
    )
    requireThat(
      r && (await attendancePolicy(r.business_id, db)).enabled,
      410,
      'Request expired, disabled or already used.',
    )
    const activeOrigin = getAttendancePublicOrigin()
    requireThat(
      !r.origin || !isQuickTunnelOrigin(r.origin) || (activeOrigin && r.origin === activeOrigin),
      410,
      'This attendance link belongs to a previous tunnel URL session. Request a fresh Check in / Check out link via WhatsApp.',
    )
    requireThat(
      Date.now() - v.timestamp < 90000 && v.timestamp <= Date.now() + 5000,
      422,
      'Request a fresh reading.',
    )
    const rad = (x) => (x * Math.PI) / 180
    const h =
      Math.sin(rad(v.lat - r.lat) / 2) ** 2 +
      Math.cos(rad(v.lat)) * Math.cos(rad(r.lat)) * Math.sin(rad(v.lng - r.lng) / 2) ** 2
    const distance = 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
    requireThat(v.accuracy <= r.max_accuracy_m, 422, 'Location accuracy insufficient.')
    requireThat(
      distance + v.accuracy <= r.radius_m,
      422,
      'Outside the allowed area or too close to its boundary.',
    )
    const code = randomBytes(4).toString('hex')
    await query(
      'UPDATE ops_attendance SET distance_m=?,accuracy_m=?,challenge=? WHERE id=?',
      [distance, v.accuracy, code, r.id],
      db,
    )
    return {
      ok: true,
      challenge: code,
      action: r.action,
      office: r.office,
      name: r.name,
      distanceMeters: Math.round(distance),
      summary:
        'Location check passed for ' +
        r.name +
        ' at ' +
        r.office +
        '. From your registered WhatsApp number reply CONFIRM ' +
        code +
        ' to record ' +
        r.action +
        '.',
    }
  })
  res.json(result)
}
async function financial(b, db) {
  const s = await settings(b, db)
  const day = localMinute(s.timezone).slice(0, 10),
    period = day.slice(0, 7)
  const balance = await one(
    "SELECT * FROM ops_cash WHERE business_id=? AND kind='snapshot' AND day<=? ORDER BY day DESC,id DESC LIMIT 1",
    [b, day],
    db,
  )
  const invoices = await query(
    "SELECT v.id,v.number,v.buyer,v.outstanding,v.due,v.issued,v.paused,v.net_recovered,EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.kind='Dispute' AND t.state='Pending') disputed,LEAST(v.outstanding,COALESCE((SELECT SUM(p.amount) FROM payment_commitments p WHERE p.invoice_id=v.id AND v.paused=0 AND NOT EXISTS(SELECT 1 FROM followup_tasks ft WHERE ft.invoice_id=v.id AND ft.kind='Dispute' AND ft.state='Pending') AND p.state='Promised' AND p.promised_on BETWEEN ? AND LAST_DAY(?)),0)) expected FROM live_invoice_balances v WHERE v.business_id=? AND v.is_test=0 AND v.archived=0 ORDER BY v.due,v.outstanding DESC",
    [day, day, b],
    db,
  )
  const payroll = await one(
    'SELECT COALESCE(SUM(amount-paid),0) n FROM workforce_payroll WHERE business_id=? AND due<=LAST_DAY(?)',
    [b, day],
    db,
  )
  const estimates = await one(
    'SELECT COALESCE(SUM(salary_paise),0) n FROM workforce_workers w WHERE business_id=? AND active=1 AND (joined IS NULL OR joined<=LAST_DAY(?)) AND NOT EXISTS(SELECT 1 FROM workforce_payroll p WHERE p.worker_id=w.id AND p.period=?)',
    [b, day, period],
    db,
  )
  const expense = await one(
    "SELECT COALESCE(SUM(amount),0) n FROM ops_cash WHERE business_id=? AND kind='expense' AND day BETWEEN ? AND LAST_DAY(?)",
    [b, day, day],
    db,
  )
  const expected = invoices.reduce((n, i) => n + cents(i.expected), 0n),
    obligation = BigInt(payroll.n) + BigInt(estimates.n) + cents(expense.n)
  const conservative = balance ? cents(balance.amount) - obligation : null
  const fmt = (n) => (n === null ? null : (n < 0n ? '-' : '') + decimal(n < 0n ? -n : n))
  return {
    potential: fmt(
      conservative === null
        ? null
        : conservative +
            invoices.filter((i) => i.due <= day).reduce((n, i) => n + cents(i.outstanding), 0n),
    ),
    day,
    cash: balance?.amount ?? null,
    snapshotDate: balance?.day ?? null,
    stale: !!balance && balance.day < day,
    outstanding: fmt(invoices.reduce((n, i) => n + cents(i.outstanding), 0n)),
    expected: fmt(expected),
    payroll: fmt(BigInt(payroll.n)),
    estimatedPayroll: fmt(BigInt(estimates.n)),
    expenses: expense.n,
    conservative: fmt(conservative),
    projected: fmt(conservative === null ? null : conservative + expected),
    priorities: invoices.filter((i) => cents(i.outstanding) > 0n).slice(0, 20),
  }
}
api.post('/cash', async (req, res) => {
  const v = z
    .object({
      kind: z.enum(['snapshot', 'expense']),
      amount: money,
      day: z.iso.date(),
      note: z.string().max(180),
    })
    .parse(req.body)
  const s = await settings(req.b)
  requireThat(
    v.kind !== 'snapshot' || v.day <= localMinute(s.timezone).slice(0, 10),
    422,
    'Select a current or past snapshot date.',
  )
  await query('INSERT INTO ops_cash(business_id,kind,amount,day,note) VALUES(?,?,?,?,?)', [
    req.b,
    v.kind,
    v.amount,
    v.day,
    v.note,
  ])
  res.json({ ok: true })
})
const taskRows = (b, db) =>
  query(
    'SELECT t.*,w.name FROM ops_tasks t JOIN workforce_workers w ON w.id=t.worker_id WHERE t.business_id=? ORDER BY t.deadline,t.id',
    [b],
    db,
  )
async function report(b, db) {
  const f = await financial(b, db),
    tasks = await taskRows(b, db),
    a = await one(
      'SELECT COUNT(DISTINCT worker_id) n FROM ops_attendance WHERE business_id=? AND local_day=? AND confirmed IS NOT NULL',
      [b, f.day],
      db,
    )
  return [
    'Business report · ' + f.day,
    'Outstanding INR ' + f.outstanding,
    'Expected commitments INR ' + f.expected,
    'Cash snapshot INR ' +
      (f.cash ?? 'unknown') +
      ' · ' +
      (f.snapshotDate ?? 'no snapshot') +
      (f.stale ? ' (outdated)' : ''),
    'Planned expenses INR ' + f.expenses,
    'Potential month-end cash INR ' + (f.potential ?? 'unknown'),
    'Pending payroll INR ' + f.payroll,
    'Estimated payroll INR ' + f.estimatedPayroll,
    'Conservative month-end cash INR ' + (f.conservative ?? 'unknown'),
    'Expected month-end cash INR ' + (f.projected ?? 'unknown'),
    tasks.filter((t) => !['Cancelled', 'Completed'].includes(t.state)).length + ' open tasks',
    a.n + ' workers recorded attendance today',
  ].join('\n')
}
api.get('/report.pdf', async (req, res) =>
  res
    .attachment('Business report.pdf')
    .send(
      await makePDF('Business report', [['Workspace summary', (await report(req.b)).split('\n')]]),
    ),
)
api.get('/reports/:id/pdf', async (req, res) => {
  const n = await one(
    'SELECT attachment_id FROM workforce_notifications WHERE business_id=? AND id=?',
    [req.b, req.params.id],
  )
  const a = n?.attachment_id && (await getAttachmentForBusiness(req.b, n.attachment_id))
  if (a) return res.attachment(a.name).type(a.mime).send(a.data)
  res
    .attachment('Business report.pdf')
    .send(
      await makePDF('Business report', [['Workspace summary', (await report(req.b)).split('\n')]]),
    )
})
async function reportsHistoryList(b) {
  return query(
    `SELECT n.id,n.request_key,n.title,n.body,n.channel,n.rule_name,n.attachment_id,n.created_at,
            r.destination,r.state,r.detail,r.submitted_at,r.delivered_at,r.read_at
     FROM workforce_notifications n
     LEFT JOIN workforce_notification_recipients r ON r.notification_id=n.id AND r.business_id=n.business_id
     WHERE n.business_id=? AND (n.request_key LIKE 'daily:%' OR n.body LIKE 'Business report%')
     ORDER BY n.id DESC LIMIT 25`,
    [b],
  )
}

async function unifiedActivityList(b) {
  const [opsEv, agentEv, emailEv, rzpEv, wfEv, notifEv, cashEv] = await Promise.all([
    query(
      `SELECT CONCAT('op-',id) uid,created_at,
         CASE
           WHEN kind IN ('Copilot result','Owner command') THEN 'Copilot'
           WHEN kind IN ('Assigned','Acknowledged','In Progress','Blocked','Submitted','Completed','Cancelled','Task review') THEN 'Tasks'
           WHEN kind IN ('Remote work','Approved leave','Location unavailable','Owner correction','Attendance') THEN 'Attendance'
           WHEN kind LIKE '%Report%' THEN 'Reports'
           ELSE 'Operations'
         END module,
         kind action,
         IF(task_id IS NOT NULL,CONCAT('TASK-',task_id),IF(worker_id IS NOT NULL,CONCAT('Worker #',worker_id),'Workspace')) related,
         IF(kind='Needs review','Failed','Completed') status,
         detail,
         IF(kind='Needs review',detail,'') failure_reason
       FROM ops_events WHERE business_id=? ORDER BY created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('ag-',a.id) uid,a.created_at,
         IF(a.tool LIKE '%payment%' OR a.tool LIKE '%reconcil%','Razorpay','Recovery') module,
         a.tool action,
         i.number related,
         IF(a.tool='agent_error','Failed','Completed') status,
         a.summary detail,
         IF(a.tool='agent_error',a.summary,'') failure_reason
       FROM agent_actions a JOIN live_invoice_balances i ON i.id=a.invoice_id
       WHERE a.business_id=? ORDER BY a.created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('em-',e.id) uid,e.created_at,
         e.transport module,
         CONCAT(e.direction,' ',e.transport) action,
         i.number related,
         COALESCE(NULLIF(e.provider_status,''),NULLIF(e.processing_status,''),'Processed') status,
         CONCAT(e.subject,IF(e.address<>'',CONCAT(' · ',e.address),'')) detail,
         IF(e.provider_status='Failed' OR e.processing_status IN ('Failed','Owner review required'),CONCAT(COALESCE(e.provider_status,''),IF(e.processing_status<>'',CONCAT(' ',e.processing_status),'')),'') failure_reason
       FROM emails e JOIN live_invoice_balances i ON i.id=e.invoice_id
       WHERE e.business_id=? AND e.transport IN ('Gmail','WhatsApp') ORDER BY e.created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('rp-',r.id) uid,r.created_at,
         'Razorpay' module,
         CONCAT('Reconciliation: ',r.event_kind) action,
         i.number related,
         r.status status,
         r.summary detail,
         IF(r.status='NeedsReview',r.summary,'') failure_reason
       FROM payment_reconciliations r JOIN live_invoice_balances i ON i.id=r.invoice_id
       WHERE r.business_id=? ORDER BY r.created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('wf-',w.id) uid,w.created_at,
         'Workforce' module,
         'Workforce event' action,
         'Workforce' related,
         'Completed' status,
         w.description detail,
         '' failure_reason
       FROM workforce_activity w WHERE w.business_id=? ORDER BY w.created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('wn-',r.id) uid,n.created_at,
         IF(n.channel='email','Gmail','WhatsApp') module,
         n.title action,
         COALESCE(r.destination,'Recipient') related,
         r.state status,
         LEFT(r.body,180) detail,
         IF(r.state IN ('Failed','Paused','Delivery uncertain'),COALESCE(r.detail,r.state),'') failure_reason
       FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id
       WHERE r.business_id=? ORDER BY n.created_at DESC LIMIT 30`,
      [b],
    ),
    query(
      `SELECT CONCAT('cf-',c.id) uid,c.created_at,
         'Cash Flow' module,
         IF(c.kind='snapshot','Cash snapshot','Planned expense') action,
         c.day related,
         'Completed' status,
         CONCAT('INR ',c.amount,IF(c.note IS NOT NULL AND c.note<>'',CONCAT(' · ',c.note),'')) detail,
         '' failure_reason
       FROM ops_cash c WHERE c.business_id=? ORDER BY c.created_at DESC LIMIT 30`,
      [b],
    ),
  ])
  return [...opsEv, ...agentEv, ...emailEv, ...rzpEv, ...wfEv, ...notifEv, ...cashEv]
    .sort((a, bRow) => String(bRow.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, 120)
}

api.get('/', async (req, res) => {
  const b = req.b,
    c = await config(b),
    s = await settings(b)
  const attendanceRuntime = await refreshAttendanceRuntime()
  const cash = await financial(b)
  const tasks = await taskRows(b)
  const attendance = await query(
    'SELECT w.name,a.worker_id,a.action,a.local_day,a.confirmed,a.distance_m,a.accuracy_m,CASE WHEN a.action="out" THEN TIMESTAMPDIFF(MINUTE,LAG(a.confirmed) OVER(PARTITION BY a.worker_id,a.local_day ORDER BY a.confirmed,a.id),a.confirmed) END duration FROM ops_attendance a JOIN workforce_workers w ON a.worker_id=w.id WHERE a.business_id=? AND confirmed IS NOT NULL ORDER BY confirmed DESC',
    [b],
  )
  const exceptions = await query(
    'SELECT e.*,w.name FROM ops_exceptions e JOIN workforce_workers w ON w.id=e.worker_id WHERE e.business_id=? ORDER BY day DESC',
    [b],
  )
  const impactData = await impact(b)
  const todayWorkers = await query('SELECT id,active FROM workforce_workers WHERE business_id=?', [b])
  const activeWorkerIds = new Set(todayWorkers.filter((w) => w.active).map((w) => w.id))
  const todayCheckIns = new Set(
    attendance.filter((a) => a.local_day === cash.day && a.action === 'in').map((a) => a.worker_id),
  )
  const todayCheckOuts = new Set(
    attendance.filter((a) => a.local_day === cash.day && a.action === 'out').map((a) => a.worker_id),
  )
  const todayExceptions = exceptions.filter((e) => e.day === cash.day)
  res.json({
    attendancePolicy: await attendancePolicy(b),
    attendanceRuntime,
    attendancePublicOriginConfigured: attendanceRuntime.configured,
    attendancePublicOriginHint: attendanceRuntime.publicOrigin,
    attendanceMobileReady: attendanceRuntime.mobileReady,
    impact: impactData,
    reportsHistory: await reportsHistoryList(b),
    unifiedActivity: await unifiedActivityList(b),
    attendanceSummary: {
      activeWorkers: activeWorkerIds.size,
      checkInsToday: todayCheckIns.size,
      checkOutsToday: todayCheckOuts.size,
      noCheckInToday: [...activeWorkerIds].filter((id) => !todayCheckIns.has(id)).length,
      exceptionsToday: todayExceptions.length,
      remoteToday: todayExceptions.filter((e) => e.kind === 'Remote work').length,
    },
    exceptions,
    config: {
      office: c.office,
      lat: c.lat,
      lng: c.lng,
      radius: c.radius_m,
      accuracy: c.accuracy_m,
      owner: c.owner_verified ? c.owner_phone : null,
      ownerPhone: c.owner_phone || '',
      ownerVerified: Boolean(c.owner_verified),
      hour: c.daily_hour,
      channel: c.report_channel,
      alerts: !!c.alerts,
    },
    now: localMinute(s.timezone),
    tasks,
    attendance,
    cash,
    report: await report(b),
    incomingReview: await query(
      "SELECT phone,body,state,created_at FROM ops_inbox WHERE business_id=? AND state='Needs review' ORDER BY created_at DESC LIMIT 50",
      [b],
    ),
    activity: (
      await Promise.all([
        query(
          'SELECT kind,detail,created_at,task_id FROM ops_events WHERE business_id=? ORDER BY created_at DESC LIMIT 60',
          [b],
        ),
        query(
          'SELECT tool kind,summary detail,created_at,NULL task_id FROM agent_actions WHERE business_id=? ORDER BY created_at DESC LIMIT 60',
          [b],
        ),
        query(
          "SELECT 'Workforce' kind,description detail,created_at,NULL task_id FROM workforce_activity WHERE business_id=? ORDER BY created_at DESC LIMIT 60",
          [b],
        ),
      ])
    )
      .flat()
      .sort((a, bRow) => String(bRow.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, 150),
  })
})
api.post('/owner', async (req, res) => {
  const phone = z
    .union([z.literal(''), z.string().regex(/^\+[1-9]\d{7,14}$/)])
    .parse(req.body.phone)
  const code = randomBytes(12).toString('hex')
  await config(req.b)
  await query(
    'UPDATE ops_config SET owner_phone=?,owner_verified=0,challenge=?,expires=UTC_TIMESTAMP()+INTERVAL 10 MINUTE WHERE business_id=?',
    [phone || null, phone ? hash(code) : null, req.b],
  )
  res.json({
    summary: phone
      ? 'Send VERIFY ' +
        code +
        ' from that number to the connected WhatsApp account within ten minutes.'
      : 'Owner access revoked.',
  })
})
api.post('/attendance-runtime/check', async (req, res) => {
  const attendanceRuntime = await refreshAttendanceRuntime({ force: true })
  res.json({ ok: true, attendanceRuntime })
})
api.post('/schedule', async (req, res) => {
  const v = z
    .object({
      hour: z.number().int().min(0).max(23).nullable(),
      channel: z.enum(['email', 'whatsapp_web']),
      alerts: z.boolean(),
    })
    .parse(req.body)
  await config(req.b)
  await query('UPDATE ops_config SET daily_hour=?,report_channel=?,alerts=? WHERE business_id=?', [
    v.hour,
    v.channel,
    v.alerts,
    req.b,
  ])
  res.json({ ok: true })
})
async function ownerMessage(db, s, c, k, body, channel, rule) {
  const dest = channel === 'email' ? s.mailbox : c.owner_verified && c.owner_phone
  requireThat(dest, 409, 'Connect an owner delivery channel first.')
  const r = await query(
    "INSERT IGNORE INTO workforce_notifications(business_id,request_key,title,template,body,channel,rule_name,run_at) VALUES(?,?,'Business update','general',?,?,?,UTC_TIMESTAMP())",
    [s.business_id, k, body, channel, rule],
    db,
  )
  if (r.affectedRows && body.startsWith('Business report · ')) {
    const data = await makePDF('Daily business report', [[s.company, body.split('\n')]])
    const attachment = await query(
      'INSERT INTO workforce_attachments(business_id,name,mime,size_bytes,sha256,data,expires_at) VALUES(?,?,?,?,?,?,NULL)',
      [
        s.business_id,
        'Daily business report.pdf',
        'application/pdf',
        data.length,
        createHash('sha256').update(data).digest('hex'),
        data,
      ],
      db,
    )
    await query(
      'UPDATE workforce_notifications SET attachment_id=? WHERE business_id=? AND id=?',
      [attachment.insertId, s.business_id, r.insertId],
      db,
    )
  }
  if (r.affectedRows)
    await query(
      "INSERT INTO workforce_notification_recipients(business_id,notification_id,destination,body,language,state,next_at) VALUES(?,?,?,?,'English','Queued',UTC_TIMESTAMP())",
      [s.business_id, r.insertId, dest, body],
      db,
    )
}
api.post('/report/generate', async (req, res) => {
  const k = req.body?.key ? z.uuid().parse(req.body.key) : key()
  const generated = await tx(async (db) => {
    const body = await report(req.b, db)
    await event(db, req.b, 'report:' + k, 'Report generated', body.split('\n').slice(0, 3).join(' · '))
    return body
  })
  res.json({ report: generated, summary: 'Business report generated from live data.' })
})
api.post('/report', async (req, res) => {
  const k = z.uuid().parse(req.body.key)
  const requestedChannel = req.body?.channel ? z.enum(['email', 'whatsapp_web']).parse(req.body.channel) : null
  await tx(async (db) => {
    const s = await settings(req.b, db, true),
      c = await config(req.b, db)
    requireThat(!s.paused, 409, 'Emergency pause is enabled.')
    const ch = requestedChannel || c.report_channel
    await ownerMessage(db, s, c, k, await report(req.b, db), ch, 'explicit')
    await event(db, req.b, 'report-q:' + k, 'Report queued', `Queued via ${ch === 'email' ? 'Gmail' : 'WhatsApp'}`)
  })
  res.json({ summary: 'Report queued for delivery.' })
})
const DEMO_COPILOT_RE = /^(?:show pending invoices|pending invoices dikhao|show today's attendance|show attendance|aaj ki attendance batao|show pending salaries|pending salary|show open tasks|show business summary|generate business report)$/i
async function copilot(db, s, raw, k, demo = false) {
  const b = s.business_id,
    text = z.string().trim().min(2).max(600).parse(raw)
  const assignment = /^assign (.+?) to (.+?) by (\d{4}-\d\d-\d\dT\d\d:\d\d)$/i.exec(text)
  if (assignment) {
    const ws = await query(
      'SELECT id FROM workforce_workers WHERE business_id=? AND active=1 AND name=?',
      [b, assignment[2]],
      db,
    )
    requireThat(ws.length === 1, 422, 'Provide one unique active worker name.')
    const r = await assign(db, s, {
      key: k,
      title: assignment[1],
      ids: [ws[0].id],
      deadline: assignment[3],
      priority: 'Normal',
      remind: true,
    })
    return 'Assigned TASK-' + r.ids[0] + '.'
  }
  if (/^(show |list )?(open )?tasks$/i.test(text))
    return (
      (await taskRows(b, db))
        .filter((t) => !['Completed', 'Cancelled'].includes(t.state))
        .slice(0, 25)
        .map((t) => 'TASK-' + t.id + ' ' + t.name + ' · ' + t.title + ' · ' + t.state)
        .join('\n') || 'No open tasks.'
    )
  if (invoiceInstruction.test(text))
    return (
      (await financial(b, db)).priorities
        .filter(
          (i) =>
            !text.toLowerCase().includes('overdue') || i.due < localMinute(s.timezone).slice(0, 10),
        )
        .map((i) => i.number + ' · ' + i.buyer + ' · INR ' + i.outstanding + ' due ' + i.due)
        .join('\n') || 'No outstanding live invoices.'
    )
  if (/^(aaj ki attendance batao|show attendance|today'?s attendance|attendance status)$/i.test(text)) {
    const todayLocal = localMinute(s.timezone).slice(0, 10)
    const ws = await query('SELECT id,name FROM workforce_workers WHERE business_id=? AND active=1 ORDER BY name', [b], db)
    const att = await query(
      'SELECT worker_id,action FROM ops_attendance WHERE business_id=? AND local_day=? AND confirmed IS NOT NULL',
      [b, todayLocal],
      db,
    )
    const ex = await query('SELECT worker_id,kind FROM ops_exceptions WHERE business_id=? AND day=?', [b, todayLocal], db)
    const inIds = new Set(att.filter((a) => a.action === 'in').map((a) => a.worker_id))
    const outIds = new Set(att.filter((a) => a.action === 'out').map((a) => a.worker_id))
    return `Attendance ${todayLocal}: ${inIds.size} check-in(s), ${outIds.size} check-out(s), ${Math.max(0, ws.length - inIds.size)} without check-in, ${ex.length} owner exception(s).`
  }
  if (/^(pending salary kitni hai|pending salary|show pending salaries|is month ki pending salary batao|payroll status)$/i.test(text)) {
    const fin = await financial(b, db)
    return `Generated pending payroll: INR ${fin.payroll}. Estimated remaining monthly payroll: INR ${fin.estimatedPayroll}.`
  }
  if (/^(cash flow status batao|show cash flow|cash flow summary)$/i.test(text)) {
    const fin = await financial(b, db)
    return `Cash Flow (${fin.day}): Snapshot INR ${fin.cash ?? 'not set'} · Expected commitments INR ${fin.expected} · Payroll & expenses INR ${sumMoney(fin.payroll, fin.estimatedPayroll, fin.expenses)} · Conservative balance INR ${fin.conservative ?? 'unknown'} · Expected balance INR ${fin.projected ?? 'unknown'}.`
  }
  const hinglishAssign = /^(.+?)\s+ko\s+(.+?)\s+(?:ka|ki)\s+task\s+assign\s+karo$/i.exec(text)
  if (hinglishAssign) {
    const nameTarget = hinglishAssign[1].trim()
    const taskTitle = hinglishAssign[2].trim()
    const ws = await query(
      'SELECT id,name FROM workforce_workers WHERE business_id=? AND active=1 AND consent=1 AND mobile IS NOT NULL AND LOWER(name) LIKE ?',
      [b, `${nameTarget.toLowerCase()}%`],
      db,
    )
    requireThat(ws.length === 1, 422, 'Specify one unique active consenting worker name with WhatsApp number.')
    const tomorrow = localMinute(s.timezone, new Date(Date.now() + 86400000)).slice(0, 10) + 'T18:00'
    const r = await assign(db, s, {
      key: k,
      title: taskTitle,
      description: `Assigned via AI Copilot: ${text}`,
      ids: [ws[0].id],
      deadline: tomorrow,
      priority: 'Normal',
      remind: true,
    })
    return `Assigned TASK-${r.ids[0]} (${taskTitle}) to ${ws[0].name} due ${tomorrow} ${s.timezone}.`
  }
  if (/^(show |list )?workers$/i.test(text))
    return (
      (
        await query(
          'SELECT name,department FROM workforce_workers WHERE business_id=? AND active=1 ORDER BY name',
          [b],
          db,
        )
      )
        .map((w) => w.name + ' · ' + w.department)
        .join('\n') || 'No active workers.'
    )
  if (reportInstruction.test(text))
    return demo ? 'Synthetic business report prepared from Demo Mode records. No provider delivery was queued.' : report(b, db)
  return interpret(db, s, text, k)
}
api.post('/copilot', copilotRateLimit, async (req, res) => {
  if (req.demo && !DEMO_COPILOT_RE.test(String(req.body.instruction || '').trim()))
    return res.status(403).json({ error: 'Demo Copilot supports the listed read-only sample instructions.' })
  const k = z.uuid().parse(req.body.key)
  const summary = await tx(async (db) => {
    const s = await settings(req.b, db, true)
    const previous = await one(
      'SELECT detail FROM ops_events WHERE business_id=? AND event_key=?',
      [req.b, 'copilot:' + k],
      db,
    )
    if (previous) return previous.detail
    const result = await copilot(db, s, req.body.instruction, k, Boolean(req.demo))
    await event(db, req.b, 'copilot:' + k, 'Copilot result', result)
    return result
  })
  const status = /queued/i.test(summary)
    ? 'Queued'
    : /scheduled/i.test(summary)
      ? 'Scheduled'
      : /please specify|ambiguous/i.test(summary)
        ? 'Awaiting clarification'
        : 'Completed'
  res.json({ summary, status })
})

export async function routeOperations({ businessId: b, msg, senderPhone: phone }) {
  const rawId = String(msg?.id?._serialized || msg?.id?.id || '').trim()
  if (!phone || !rawId) return false
  const body = String(msg.body || '')
      .trim()
      .slice(0, 4000),
    k = hash(rawId)
  const person = await one(
    'SELECT id FROM workforce_workers WHERE business_id=? AND mobile=? AND active=1 AND consent=1',
    [b, phone],
  )
  const owner = await one(
    'SELECT owner_verified FROM ops_config WHERE business_id=? AND owner_phone=?',
    [b, phone],
  )
  if (!person && !owner) return false
  if (
    person &&
    !owner &&
    !msg.hasMedia &&
    !/task|attendance|check[ -]?(in|out)|confirm |i have arrived|office aa gaya|aaj ka kaam|start|okay|^ok\b|percent|%|problem|block|submit|complete|acknowledge|received/i.test(
      body,
    )
  )
    return false
  const ownerCommand = !!owner && /^(VERIFY |COPILOT )/i.test(body)
  const ref = body.match(/\bTASK-(\d+)\b/i)
  const buyer = await one(
    'SELECT id FROM live_invoice_balances WHERE business_id=? AND buyer_phone=? AND archived=0 AND whatsapp_consent=1 LIMIT 1',
    [b, phone],
  )
  const isExplicitAttendance =
    /^(check[ -]?in|check[ -]?out|attendance(?: (?:laga do|mark karo))?|i have arrived|main office aa gaya|confirm [a-f0-9]{8})[.!? ]*$/i.test(
      body,
    )
  if (!ownerCommand && (!person || (buyer && !ref && !isExplicitAttendance))) return false
  try {
    return await exclusive(getWhatsAppLockName(b, rawId, 'ops'), async () => {
      const claim = await query(
        "INSERT IGNORE INTO ops_inbox(business_id,provider_id,phone,body,state) VALUES(?,?,?,?,'Processing')",
        [b, rawId, phone, /^(verify|confirm) /i.test(body) ? 'Verification response' : body],
      )
      if (!claim.affectedRows) return true
      try {
        const isAttendanceReq =
          /^(check[ -]?in|check[ -]?out|attendance(?: (?:laga do|mark karo))?|i have arrived|main office aa gaya)[.!? ]*$/i.test(
            body,
          )
        const verifiedAttRuntime =
          !ownerCommand && isAttendanceReq ? await verifyAttendanceReadyForLink() : null

        await tx(async (db) => {
          const s = await settings(b, db, true),
            c = await config(b, db),
            w =
              person &&
              (await one(
                'SELECT * FROM workforce_workers WHERE id=? AND business_id=? AND active=1 AND consent=1 AND mobile=? FOR UPDATE',
                [person.id, b, phone],
                db,
              ))
          if (!ownerCommand && !w) return
          const inserted = await event(
            db,
            b,
            k,
            ownerCommand ? 'Owner command' : 'Worker message',
            /^(verify|confirm) /i.test(body) ? 'Verification response' : body,
            w?.id || null,
          )
          if (!inserted.affectedRows) return
          if (ownerCommand) {
            if (c.owner_phone !== phone) return
            if (/^VERIFY /i.test(body)) {
              await query(
                'UPDATE ops_config SET owner_verified=1,challenge=NULL WHERE business_id=? AND owner_phone=? AND expires>UTC_TIMESTAMP() AND challenge=?',
                [b, phone, hash(body.slice(7).trim())],
                db,
              )
              return
            }
            if (!c.owner_verified || s.paused) return
            const stable =
              k.slice(0, 8) +
              '-' +
              k.slice(8, 12) +
              '-4' +
              k.slice(13, 16) +
              '-8' +
              k.slice(17, 20) +
              '-' +
              k.slice(20, 32)
            const response = await copilot(db, s, body.slice(8), stable)
            await ownerMessage(db, s, c, 'copilot:' + k, response, 'whatsapp_web', 'explicit')
            return
          }
          if (s.paused) return
          const reply = (body, file = null) =>
            message(db, s, w.id, 'reply:' + k, 'Workforce response', body, file)
          const check =
            /^(check[ -]?in|check[ -]?out|attendance(?: (?:laga do|mark karo))?|i have arrived|main office aa gaya)[.!? ]*$/i.exec(
              body,
            )
          if (check) {
            if (!(await attendancePolicy(b, db)).enabled) {
              await reply('Attendance verification is currently disabled by the owner.')
              return
            }
            if (!c.office) {
              await reply('Contact the owner to configure the office attendance location first.')
              return
            }
            if (!verifiedAttRuntime?.configured || !verifiedAttRuntime?.mobileReady) {
              const reason =
                verifiedAttRuntime?.lastError ||
                'No active public HTTPS attendance origin is reachable right now.'
              await reply(
                `Public HTTPS attendance verification is unavailable right now (${reason}). Ask the owner to start the attendance tunnel (npm run dev:attendance) or record an attendance exception.`,
              )
              return
            }
            const origin = verifiedAttRuntime.publicOrigin
        const token = randomBytes(32).toString('hex'),
          action = /out/i.test(check[1]) ? 'out' : 'in'
        const todayLocal = localMinute(s.timezone).slice(0, 10)
        const prevToday = await one(
          'SELECT action FROM ops_attendance WHERE business_id=? AND worker_id=? AND local_day=? AND confirmed IS NOT NULL ORDER BY confirmed DESC,id DESC LIMIT 1',
          [b, w.id, todayLocal],
          db,
        )
        if (action === 'in' && prevToday?.action === 'in') {
          await reply('You are already checked in today (' + todayLocal + '). Send Check out when leaving.')
          return
        }
        if (action === 'out' && (!prevToday || prevToday.action === 'out')) {
          await reply('No active check-in found for today (' + todayLocal + '). Send Check in first.')
          return
        }
        await query(
          'UPDATE ops_attendance SET expires=UTC_TIMESTAMP() WHERE business_id=? AND worker_id=? AND confirmed IS NULL',
          [b, w.id],
          db,
        )
        await query(
          'INSERT INTO ops_attendance(business_id,worker_id,token_hash,action,origin,expires) VALUES(?,?,?,?,?,UTC_TIMESTAMP()+INTERVAL 10 MINUTE)',
          [b, w.id, hash(token), action, origin],
          db,
        )
        await reply(
          'Check-' +
            action +
            ' for ' +
            w.name +
            ' at ' +
            c.office +
            '. Open within ten minutes: ' +
            new URL('/attendance', origin).href +
            '#' +
            token,
        )
        return
      }
      if (/^confirm [a-f0-9]{8}$/i.test(body)) {
        const a = await one(
          'SELECT * FROM ops_attendance WHERE business_id=? AND worker_id=? AND expires>UTC_TIMESTAMP() AND confirmed IS NULL AND challenge=? FOR UPDATE',
          [b, w.id, body.slice(8).toLowerCase()],
          db,
        )
        if (!a || !(await attendancePolicy(b, db)).enabled) {
          await reply('Attendance request expired or already used.')
          return
        }
        const day = localMinute(s.timezone).slice(0, 10),
          prev = await one(
            'SELECT action FROM ops_attendance WHERE business_id=? AND worker_id=? AND local_day=? AND confirmed IS NOT NULL ORDER BY confirmed DESC,id DESC LIMIT 1',
            [b, w.id, day],
            db,
          )
        if (a.action === (prev?.action || 'out')) {
          await reply('This check-in or check-out is out of sequence.')
          return
        }
        await query(
          'UPDATE ops_attendance SET confirmed=UTC_TIMESTAMP(),local_day=? WHERE id=?',
          [day, a.id],
          db,
        )
        await reply('Recorded check-' + a.action + ' for ' + day + '.')
        return
      }
      const tasks = await query(
        "SELECT * FROM ops_tasks WHERE business_id=? AND worker_id=? AND state NOT IN ('Completed','Cancelled') ORDER BY deadline",
        [b, w.id],
        db,
      )
      if (/my tasks|aaj ka kaam|list tasks/i.test(body)) {
        await reply(
          tasks
            .map((t) => 'TASK-' + t.id + ' ' + t.title + ' · ' + t.deadline + ' · ' + t.state)
            .join('\n') || 'No open tasks.',
        )
        return
      }
      const t = ref
        ? tasks.find((t) => t.id === Number(ref[1]))
        : tasks.length === 1
          ? tasks[0]
          : null
      if (!t) {
        await reply(
          tasks.length ? 'Please include your assigned TASK-ID.' : 'No active task matched.',
        )
        return
      }
      if (/send.*(attachment|document)|task file/i.test(body)) {
        await reply(
          t.attachment_id ? 'Your assigned document.' : 'This task has no attachment.',
          t.attachment_id,
        )
        return
      }
      const pct = body.match(/\b(100|[1-9]?\d)\s*(?:%|percent)/i)
      if (
        /\b(not|never|nahi|nahin|don't|will|later|planning)\b|नहीं/i.test(body) &&
        !/^okay,? i will start/i.test(body)
      ) {
        await reply(
          'Please confirm your current task status using TASK-' +
            t.id +
            ' and start, blocked, a percentage or submitted.',
        )
        return
      }
      let state =
        msg.hasMedia || (/\b(submit(?:ted)?|complete(?:d)?|ho gaya)\b/i.test(body) && !pct)
          ? 'Submitted'
          : /block|problem/i.test(body)
            ? 'Blocked'
            : pct || /start|shuru/i.test(body)
              ? 'In Progress'
              : /^(?:TASK-\d+\s*)?(okay|ok|acknowledged|received)\b/i.test(body)
                ? 'Acknowledged'
                : null
      if (!state && ref && t.state !== 'Submitted') {
        const usage = await one(
          "SELECT COUNT(*) n FROM ai_requests WHERE business_id=? AND operation='worker_task_intent' AND created_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY",
          [b],
          db,
        )
        if (usage.n < 8) {
          try {
            const { response } = await callGeminiWithGuards({
              businessId: b,
              operation: 'worker_task_intent',
              allowFallback: false,
              contents: body.slice(0, 600),
              config: {
                systemInstruction:
                  'Classify the worker’s current reported task status in English, Hindi or Hinglish. For negation, future plans, conflicting statements or uncertainty return clarify. Return a JSON object with state only.',
                responseMimeType: 'application/json',
                responseJsonSchema: {
                  type: 'object',
                  properties: {
                    state: {
                      type: 'string',
                      enum: ['Acknowledged', 'In Progress', 'Blocked', 'Submitted', 'clarify'],
                    },
                  },
                  required: ['state'],
                },
                maxOutputTokens: 50,
              },
            })
            const inferred = JSON.parse(response.text).state
            if (['Acknowledged', 'In Progress', 'Blocked', 'Submitted'].includes(inferred))
              state = inferred
          } catch {
            /* Clarify using the deterministic reply below. */
          }
        }
      }
      if (
        !state ||
        t.state === 'Submitted' ||
        (state === 'Acknowledged' && t.state !== 'Assigned')
      ) {
        await reply(
          'Reply with TASK-' +
            t.id +
            ' and start, progress percent, blocked or submitted. Submitted work awaits owner review.',
        )
        return
      }
      let file = null
      if (msg.hasMedia) {
        const m = await msg.downloadMedia()
        requireThat(
          m?.data && m.data.length <= 14 * 1024 * 1024,
          422,
          'Submission exceeds attachment limit.',
        )
        const a = validateAttachmentFile({
          originalname:
            m.filename ||
            'submission.' +
              ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' }[m.mimetype] ||
                'bin'),
          buffer: Buffer.from(m.data, 'base64'),
        })
        file = (
          await query(
            'INSERT INTO workforce_attachments(business_id,name,mime,size_bytes,sha256,data,expires_at) VALUES(?,?,?,?,?,?,NULL)',
            [b, a.name, a.mime, a.sizeBytes, a.sha256, a.data],
            db,
          )
        ).insertId
      }
      const progress = state === 'Submitted' ? 100 : pct ? Number(pct[1]) : t.progress
      await query(
        'UPDATE ops_tasks SET state=?,progress=?,submission_id=COALESCE(?,submission_id) WHERE id=?',
        [state, progress, file, t.id],
        db,
      )
      if (state === 'Submitted')
        await query(
          "UPDATE workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id SET r.state='Cancelled' WHERE r.business_id=? AND n.request_key LIKE ? AND r.state IN ('Scheduled','Queued','Paused')",
          [b, 'task-reminder:' + t.id + ':%'],
          db,
        )
      await event(db, b, 'update:' + k, state, body, w.id, t.id)
      await reply('TASK-' + t.id + ' recorded as ' + state + ' (' + progress + '%).')
    })
    await query("UPDATE ops_inbox SET state='Processed' WHERE business_id=? AND provider_id=?", [
      b,
      rawId,
    ])
  } catch (err) {
    await query("UPDATE ops_inbox SET state='Needs review' WHERE business_id=? AND provider_id=?", [
      b,
      rawId,
    ])
    throw err
  }
      return true
    })
  } catch (err) {
    if (err?.status === 409) return true
    throw err
  }
}
export async function operationsTick(b) {
  await tx(async (db) => {
    const s = await settings(b, db, true)
    if (!s.autopilot || s.paused) return
    const c = await config(b, db),
      now = localMinute(s.timezone),
      day = now.slice(0, 10)
    const tasks = await query(
      "SELECT t.* FROM ops_tasks t JOIN workforce_workers w ON w.id=t.worker_id WHERE t.business_id=? AND t.remind=1 AND w.active=1 AND w.consent=1 AND w.mobile IS NOT NULL AND t.state NOT IN ('Submitted','Completed','Cancelled') AND t.deadline<=?",
      [b, localMinute(s.timezone, new Date(Date.now() + 86400000))],
      db,
    )
    for (const t of tasks) {
      const late = t.deadline < now,
        k = 'task-reminder:' + t.id + ':' + (late ? 'overdue' : 'upcoming')
      await message(
        db,
        s,
        t.worker_id,
        k,
        'Task reminder',
        'TASK-' +
          t.id +
          ' ' +
          t.title +
          ' is ' +
          (late ? 'overdue' : 'due soon') +
          ' · ' +
          t.deadline,
        null,
        'scheduled',
      )
      if (late && c.alerts && (c.report_channel === 'email' ? s.mailbox : c.owner_verified))
        await ownerMessage(
          db,
          s,
          c,
          'owner:' + k,
          'Overdue TASK-' + t.id + ' · ' + t.title,
          c.report_channel,
          'scheduled',
        )
    }
    if (!(c.report_channel === 'email' ? s.mailbox : c.owner_verified)) return
    if (
      c.daily_hour != null &&
      Number(now.slice(11, 13)) >= c.daily_hour &&
      !(await one(
        'SELECT id FROM workforce_notifications WHERE business_id=? AND request_key=?',
        [b, 'daily:' + day],
        db,
      ))
    )
      await ownerMessage(
        db,
        s,
        c,
        'daily:' + day,
        await report(b, db),
        c.report_channel,
        'scheduled',
      )
    if (c.alerts) {
      const f = await financial(b, db)
      if (f.projected?.startsWith('-'))
        await ownerMessage(
          db,
          s,
          c,
          'shortage:' + day,
          'Expected month-end cash shortfall INR ' + f.projected.slice(1) + '. Review Cash Flow.',
          c.report_channel,
          'scheduled',
        )
    }
  })
}

async function impact(b) {
  return one(
    "SELECT (SELECT COALESCE(SUM(net_recovered),0) FROM live_invoice_balances WHERE business_id=? AND is_test=0) AS 'Verified live collections (INR)',(SELECT COALESCE(SUM(test_verified-test_refunded),0) FROM live_invoice_balances WHERE business_id=?) AS 'Verified test collections (INR)',(SELECT COUNT(*) FROM live_invoice_balances WHERE business_id=? AND is_test=0 AND outstanding=0) AS 'Settled live invoices',(SELECT COUNT(*) FROM workforce_notification_recipients WHERE business_id=? AND worker_id IS NOT NULL AND state IN ('Submitted','Sent','Delivered','Read')) AS 'Worker submissions',(SELECT COUNT(*) FROM ops_tasks WHERE business_id=?) AS 'Assigned tasks',(SELECT COUNT(*) FROM ops_tasks WHERE business_id=? AND state='Completed') AS 'Approved tasks',(SELECT COUNT(*) FROM ops_attendance WHERE business_id=? AND confirmed IS NOT NULL) AS 'Confirmed attendance events',(SELECT COUNT(*) FROM approvals WHERE business_id=? AND state='Pending') AS 'Pending owner approvals',(SELECT COUNT(*) FROM emails WHERE business_id=? AND direction='Incoming' AND transport<>'Simulated' AND processing_status='Processed') AS 'Buyer messages processed',(SELECT COUNT(*) FROM emails WHERE business_id=? AND direction='Outgoing' AND transport<>'Simulated' AND document_id IS NOT NULL) AS 'Documents shared',(SELECT COUNT(*) FROM emails e JOIN approvals a ON a.id=e.approval_id WHERE e.business_id=? AND e.direction='Outgoing' AND e.transport<>'Simulated' AND a.kind='Reminder' AND e.delivery_mode='automatic') AS 'Automated buyer reminders',(SELECT COUNT(*) FROM workforce_notifications WHERE business_id=? AND request_key LIKE 'daily:%') AS 'Daily reports queued'",
    Array(12).fill(b),
  )
}
api.post('/exceptions', async (req, res) => {
  const v = z
    .object({
      id: z.number().int().positive(),
      day: z.iso.date(),
      kind: z.enum(['Remote work', 'Approved leave', 'Location unavailable', 'Owner correction']),
      note: z.string().trim().min(3).max(240),
    })
    .parse(req.body)
  await tx(async (db) => {
    requireThat(
      await one('SELECT id FROM workforce_workers WHERE id=? AND business_id=?', [v.id, req.b], db),
      404,
      'Worker unavailable.',
    )
    await query(
      'INSERT INTO ops_exceptions(business_id,worker_id,day,kind,note) VALUES(?,?,?,?,?)',
      [req.b, v.id, v.day, v.kind, v.note],
      db,
    )
    await event(db, req.b, key(), v.kind, v.day + ' · ' + v.note, v.id)
  })
  res.json({ ok: true })
})
api.get('/attendance.csv', async (req, res) => {
  const [attRows, excRows] = await Promise.all([
    query(
      "SELECT w.code,w.name,a.local_day,a.action,a.confirmed,'Location and WhatsApp confirmation' method FROM ops_attendance a JOIN workforce_workers w ON w.id=a.worker_id WHERE a.business_id=? AND a.confirmed IS NOT NULL",
      [req.b],
    ),
    query(
      "SELECT w.code,w.name,e.day local_day,e.kind action,e.created_at confirmed,'Owner reviewed' method FROM ops_exceptions e JOIN workforce_workers w ON w.id=e.worker_id WHERE e.business_id=?",
      [req.b],
    ),
  ])
  const rows = [...attRows, ...excRows].sort((a, bRow) =>
    String(bRow.local_day || '').localeCompare(String(a.local_day || '')),
  )
  const escape = (v) =>
    '"' +
    String(v)
      .replace(/^[=+@\-\t\r]/, "'$&")
      .replaceAll('"', '""') +
    '"'
  res
    .attachment('Attendance.csv')
    .type('text/csv')
    .send(
      [
        ['Worker ID', 'Name', 'Date', 'Action', 'Recorded UTC', 'Method'],
        ...rows.map((r) => Object.values(r)),
      ]
        .map((r) => r.map(escape).join(','))
        .join('\r\n'),
    )
})
async function interpret(db, s, text, k) {
  const b = s.business_id,
    now = localMinute(s.timezone)
  if (
    /^(?:send eligible overdue buyer reminders|sabhi eligible overdue buyers ko reminder bhejo)$/i.test(
      text,
    )
  ) {
    await query(
      "INSERT IGNORE INTO ops_recovery_requests(business_id,request_key,state) VALUES(?,?,'Queued')",
      [b, k],
      db,
    )
    return 'Queued evaluation of eligible reminders under the existing recovery policy.'
  }
  if (
    /^(?:aaj business ka status batao|is month ki pending salary batao|payroll ke liye kitna paisa chahiye|aaj ki business report generate karo)$/i.test(
      text,
    )
  )
    return report(b, db)
  const actions = [
    'overview',
    'outstanding',
    'overdue',
    'invoice',
    'worker',
    'tasks',
    'overdue_tasks',
    'attendance',
    'pending_salary',
    'commitments',
    'evidence',
    'activity',
    'impact',
    'cash',
    'assign',
    'notify',
    'schedule',
    'clarify',
  ]
  const budget = await one(
    "SELECT COUNT(*) n FROM ai_requests WHERE business_id=? AND operation='business_copilot' AND created_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY",
    [b],
    db,
  )
  requireThat(
    budget.n < 12,
    429,
    'Copilot interpretation allowance exhausted. Use the forms or standard commands.',
  )
  const { response } = await callGeminiWithGuards({
    businessId: b,
    operation: 'business_copilot',
    allowFallback: false,
    contents: JSON.stringify({ instruction: text, localTime: now, timezone: s.timezone }),
    config: {
      systemInstruction:
        'Translate the owner instruction into at most four supported tools. For writes extract exact recipient selector and content verbatim from the instruction. Use * only if all active workers were explicitly selected. For deadlines use YYYY-MM-DDTHH:mm in supplied workspace time. Never invent recipients, dates, content or authorization. If unclear or unsupported return clarify only. Never change financial records.',
      responseMimeType: 'application/json',
      responseJsonSchema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tool: { type: 'string', enum: actions },
            target: { type: 'string' },
            content: { type: 'string' },
            at: { type: 'string' },
          },
          required: ['tool', 'target', 'content', 'at'],
        },
      },
      maxOutputTokens: 600,
    },
  })
  const plan = z
    .array(
      z.object({
        tool: z.enum(actions),
        target: z.string().max(150),
        content: z.string().max(600),
        at: z.string().max(16),
      }),
    )
    .min(1)
    .max(4)
    .parse(JSON.parse(response.text))
  if (plan.some((a) => a.tool === 'clarify'))
    return 'Please specify an action, worker or invoice, and any required date and time.'
  const results = []
  for (const [idx, a] of plan.entries()) {
    let value
    if (['assign', 'notify', 'schedule'].includes(a.tool)) {
      requireThat(
        !s.paused &&
          a.content &&
          text.includes(a.content) &&
          (a.target === '*'
            ? /\b(all|sabhi|sab)\b|सभी|सब /i.test(text)
            : a.target && text.toLowerCase().includes(a.target.toLowerCase())),
        422,
        'Specify the exact recipients and message in your instruction.',
      )
      const ws = await query(
        "SELECT id FROM workforce_workers WHERE business_id=? AND active=1 AND consent=1 AND mobile IS NOT NULL AND (?='*' OR name=? OR code=?)",
        [b, a.target, a.target, a.target],
        db,
      )
      requireThat(
        ws.length && (a.target === '*' || ws.length === 1),
        422,
        'Use a unique worker name or worker ID.',
      )
      const actionKey = k.slice(0, -1) + idx,
        ids = ws.map((w) => w.id)
      if (a.tool === 'assign') {
        const r = await assign(db, s, {
          ids,
          key: actionKey,
          title: a.content,
          deadline: a.at,
          priority: 'Normal',
          remind: true,
        })
        value = 'Assigned ' + r.ids.map((id) => 'TASK-' + id).join(', ')
      } else {
        const v = {
          ids,
          channel: 'whatsapp_web',
          title: 'Worker notification',
          body: a.content,
          template: 'general',
          key: actionKey,
        }
        if (a.tool === 'schedule') {
          requireThat(
            z.iso.date().safeParse(a.at.slice(0, 10)).success &&
              /T(?:[01]\d|2[0-3]):[0-5]\d$/.test(a.at) &&
              a.at > now,
            422,
            'Specify a future date and time.',
          )
          const r = await query(
            "INSERT INTO workforce_reminders(business_id,request_key,spec,next_local,anchor_day,frequency) VALUES(?,?,?,?,?,'once') ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",
            [b, actionKey, JSON.stringify(v), a.at, Number(a.at.slice(8, 10))],
            db,
          )
          await campaign(
            db,
            s,
            { ...v, key: 'reminder:' + r.insertId + ':' + a.at, scheduled: a.at },
            'scheduled',
            true,
          )
          value = 'Scheduled for ' + a.at + ' ' + s.timezone
        } else {
          await campaign(db, s, v, 'explicit', true)
          value = 'Queued notifications for ' + ids.length + ' workers.'
        }
      }
    } else if (['invoice', 'outstanding', 'overdue', 'evidence'].includes(a.tool)) {
      const rows = await query(
        "SELECT id,number,buyer,outstanding,due FROM live_invoice_balances WHERE business_id=? AND archived=0 AND is_test=0 AND (?='' OR number=?) AND (?<>'overdue' OR due<?) ORDER BY due LIMIT 30",
        [b, a.target, a.target, a.tool, now.slice(0, 10)],
        db,
      )
      value = rows
        .filter((r) => a.tool === 'invoice' || a.tool === 'evidence' || cents(r.outstanding) > 0n)
        .map(
          (r) =>
            r.number +
            ' · ' +
            r.buyer +
            ' · INR ' +
            r.outstanding +
            (a.tool === 'evidence' ? ' · /api/invoices/' + r.id + '/evidence' : ''),
        )
        .join('\n')
    } else if (a.tool === 'worker')
      value = (
        await query(
          "SELECT name,department,code FROM workforce_workers WHERE business_id=? AND active=1 AND (?='' OR name=? OR code=?) LIMIT 30",
          [b, a.target, a.target, a.target],
          db,
        )
      )
        .map((r) => r.code + ' ' + r.name + ' ' + r.department)
        .join('\n')
    else if (a.tool === 'tasks' || a.tool === 'overdue_tasks')
      value = (await taskRows(b, db))
        .filter(
          (t) =>
            !['Completed', 'Cancelled'].includes(t.state) &&
            (a.tool === 'tasks' || t.deadline < now),
        )
        .map((t) => 'TASK-' + t.id + ' ' + t.title + ' · ' + t.state)
        .join('\n')
    else if (a.tool === 'pending_salary')
      value = (
        await query(
          'SELECT w.name,p.period,p.amount-p.paid pending FROM workforce_payroll p JOIN workforce_workers w ON w.id=p.worker_id WHERE p.business_id=? AND p.amount>p.paid ORDER BY due LIMIT 30',
          [b],
          db,
        )
      )
        .map((p) => p.name + ' ' + p.period + ' INR ' + decimal(BigInt(p.pending)))
        .join('\n')
    else if (a.tool === 'commitments')
      value = (
        await query(
          "SELECT v.number,p.amount,p.promised_on FROM payment_commitments p JOIN live_invoice_balances v ON v.id=p.invoice_id WHERE p.business_id=? AND p.state='Promised' AND v.is_test=0 ORDER BY p.promised_on LIMIT 30",
          [b],
          db,
        )
      )
        .map((p) => p.number + ' INR ' + p.amount + ' by ' + p.promised_on)
        .join('\n')
    else if (a.tool === 'activity')
      value = (
        await query(
          'SELECT kind,detail FROM ops_events WHERE business_id=? ORDER BY id DESC LIMIT 12',
          [b],
          db,
        )
      )
        .map((e) => e.kind + ' · ' + e.detail)
        .join('\n')
    else if (a.tool === 'impact')
      value = Object.entries(await impact(b))
        .map(([l, v]) => l + ' ' + v)
        .join('\n')
    else value = await report(b, db)
    results.push(value || 'No matching records.')
  }
  return results.join('\n\n')
}

async function attendancePolicy(b, db) {
  return (
    (await one(
      'SELECT enabled,checkin,checkout,retention_days FROM ops_attendance_settings WHERE business_id=?',
      [b],
      db,
    )) || { enabled: 1, checkin: '09:00', checkout: '18:00', retention_days: 90 }
  )
}
api.post('/attendance-settings', async (req, res) => {
  const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
  const v = z
    .object({
      enabled: z.boolean(),
      checkin: time,
      checkout: time,
      retention: z.number().int().min(7).max(730),
    })
    .parse(req.body)
  await query(
    'INSERT INTO ops_attendance_settings(business_id,enabled,checkin,checkout,retention_days) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),checkin=VALUES(checkin),checkout=VALUES(checkout),retention_days=VALUES(retention_days)',
    [req.b, v.enabled, v.checkin, v.checkout, v.retention],
  )
  res.json({ ok: true })
})
let lastMaintenance = 0
export async function maintainOperations() {
  if (Date.now() - lastMaintenance < 60000) return
  lastMaintenance = Date.now()
  await query(
    "UPDATE ops_inbox SET state='Needs review' WHERE state='Processing' AND created_at<UTC_TIMESTAMP()-INTERVAL 10 MINUTE",
  )
  await query(
    'DELETE a FROM ops_attendance a LEFT JOIN ops_attendance_settings p ON p.business_id=a.business_id WHERE a.expires<DATE_SUB(UTC_TIMESTAMP(),INTERVAL COALESCE(p.retention_days,90) DAY)',
  )
  const job = await one(
    "SELECT * FROM ops_recovery_requests WHERE state='Queued' ORDER BY created_at LIMIT 1",
  )
  if (job) {
    const args = [job.business_id, job.request_key],
      r = await query(
        "UPDATE ops_recovery_requests SET state='Processing' WHERE business_id=? AND request_key=? AND state='Queued'",
        args,
      )
    if (r.affectedRows) {
      try {
        await processDue(job.business_id)
        await query(
          "UPDATE ops_recovery_requests SET state='Evaluated' WHERE business_id=? AND request_key=?",
          args,
        )
      } catch {
        await query(
          "UPDATE ops_recovery_requests SET state='Needs review' WHERE business_id=? AND request_key=?",
          args,
        )
      }
    }
  }
}

export async function attendanceContext(req, res) {
  const token = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(req.body?.token)
  const row = await one(
    'SELECT b.name company,w.name,a.action,a.origin FROM ops_attendance a JOIN businesses b ON b.id=a.business_id JOIN workforce_workers w ON w.id=a.worker_id LEFT JOIN ops_attendance_settings p ON p.business_id=a.business_id WHERE a.token_hash=? AND a.expires>UTC_TIMESTAMP() AND a.confirmed IS NULL AND a.challenge IS NULL AND w.active=1 AND w.consent=1 AND COALESCE(p.enabled,1)=1',
    [hash(token)],
  )
  requireThat(row, 410, 'Attendance request unavailable or expired.')
  const activeOrigin = getAttendancePublicOrigin()
  requireThat(
    !row.origin || !isQuickTunnelOrigin(row.origin) || (activeOrigin && row.origin === activeOrigin),
    410,
    'This attendance link belongs to a previous tunnel URL session. Request a fresh Check in / Check out link via WhatsApp.',
  )
  res.set('Cache-Control', 'no-store').json({ company: row.company, name: row.name, action: row.action })
}
