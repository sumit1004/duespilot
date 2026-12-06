import { Router } from 'express'
import multer from 'multer'
import { parse } from 'csv-parse/sync'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { env, tx, query, one, requireThat, activity, fail } from './db.js'
import { today, invoiceSchema, money, date, cents, reminderBlock } from './domain.js'
import {
  invoices,
  invoice,
  details,
  editable,
  createInvoice,
  recordPayment,
  cancelDrafts,
  settings,
  reminder,
} from './ledger.js'
import { extractPDF, upload, report } from './files.js'
import { runAgent } from './agent.js'
import { approve, persistIncoming, syncInbox, testMailbox } from './mail.js'
import { mode } from './transport.js'
import { seedDemo } from './demo.js'
const file = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 16 },
}).single('file')
const api = Router()
const payment = z.object({
  amount: money,
  paid_on: date,
  method: z.enum(['Bank transfer', 'UPI', 'Cheque', 'Cash', 'Other']),
  reference: z.string().trim().max(120).optional(),
  confirmed: z.literal(true),
  request_key: z.uuid(),
})
const attention = async (b) =>
  query(
    `SELECT a.id,a.invoice_id,i.number,i.buyer,'Approval' kind,a.reason detail,a.created_at FROM approvals a JOIN invoice_balances i ON i.id=a.invoice_id WHERE a.business_id=? AND a.state='Pending'
 UNION ALL SELECT t.id,t.invoice_id,i.number,i.buyer,t.kind,t.detail,t.created_at FROM followup_tasks t JOIN invoice_balances i ON i.id=t.invoice_id WHERE t.business_id=? AND t.state='Pending' AND t.kind NOT IN ('Reminder','Commitment') AND i.archived=0
 ORDER BY created_at DESC`,
    [b, b],
  )
const activityList = (b) =>
  query(
    'SELECT a.id,a.invoice_id,a.tool,a.summary,a.created_at,i.number FROM agent_actions a JOIN invoices i ON i.id=a.invoice_id WHERE a.business_id=? ORDER BY a.id DESC LIMIT 40',
    [b],
  )
async function settingsView(b) {
  const s = await settings(b)
  return {
    business_id: b,
    name: s.name,
    demo: !!s.demo,
    active: !!s.active,
    language: s.language,
    tone: s.tone,
    interval_days: s.interval_days,
    max_reminders: s.max_reminders,
    transport: mode(s),
    mailbox: mode(s) === 'Gmail' ? s.mailbox : null,
    ai: !!env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL,
    sync:
      (await one('SELECT last_success,error FROM email_sync_state WHERE business_id=?', [b])) ||
      null,
  }
}
api.get('/dashboard/summary', async (req, res) => {
  const b = req.b
  const totals = await one(
    'SELECT COALESCE(SUM(IF(archived=0,outstanding,0)),0) outstanding, COALESCE(SUM(IF(archived=0 AND due<?,outstanding,0)),0) overdue,COALESCE(SUM(verified),0) recovered FROM invoice_balances WHERE business_id=?',
    [today(), b],
  )
  const commitments = await query(
    "SELECT c.*,i.number,i.buyer FROM payment_commitments c JOIN invoice_balances i ON i.id=c.invoice_id WHERE c.business_id=? AND c.state='Promised' AND i.archived=0 ORDER BY promised_on",
    [b],
  )
  const last = await one(
    "SELECT summary,created_at FROM agent_runs WHERE business_id=? AND state='Completed' ORDER BY id DESC LIMIT 1",
    [b],
  )
  const latest = await one(
    'SELECT state,summary FROM agent_runs WHERE business_id=? ORDER BY id DESC LIMIT 1',
    [b],
  )
  res.json({
    totals,
    actions: await attention(b),
    commitments,
    last,
    latest,
    activity: await activityList(b),
    settings: await settingsView(b),
  })
})
api.get('/dashboard/actions', async (req, res) => res.json(await attention(req.b)))
api.get(['/dashboard/activity', '/agent/activity'], async (req, res) =>
  res.json(await activityList(req.b)),
)
api.get('/settings', async (req, res) => res.json(await settingsView(req.b)))
api.patch('/settings', async (req, res) => {
  const v = z
    .object({
      name: z.string().trim().min(1).max(150),
      active: z.boolean(),
      interval_days: z.number().int().min(1).max(90),
      max_reminders: z.number().int().min(1).max(10),
      tone: z.enum(['Professional', 'Friendly', 'Firm']),
      language: z.enum(['English', 'Hindi']),
    })
    .parse(req.body)
  await tx(async (db) => {
    await query('UPDATE businesses SET name=? WHERE id=?', [v.name, req.b], db)
    await query(
      'UPDATE business_settings SET active=?,interval_days=?,max_reminders=?,tone=?,language=? WHERE business_id=?',
      [v.active, v.interval_days, v.max_reminders, v.tone, v.language, req.b],
      db,
    )
  })
  res.json(await settingsView(req.b))
})
api.post('/settings/test-email', async (req, res) =>
  res.json(await testMailbox(await settings(req.b))),
)
api.post('/demo/reset', async (req, res) => {
  await tx(async (db) => {
    const b = await one('SELECT demo FROM businesses WHERE id=? FOR UPDATE', [req.b], db)
    requireThat(b.demo, 403, 'Demo workspaces only.')
    await query('DELETE FROM buyers WHERE business_id=?', [req.b], db)
    await query('DELETE FROM documents WHERE business_id=?', [req.b], db)
    await seedDemo(db, req.b)
  })
  res.json({ ok: true })
})
api.post(['/agent/pause', '/agent/resume'], async (req, res) => {
  await query('UPDATE business_settings SET active=? WHERE business_id=?', [
    req.path.endsWith('/resume'),
    req.b,
  ])
  res.json({ ok: true })
})
api.post('/agent/run', async (req, res) => {
  let id = req.body.invoice_id
  if (!id) {
    const s = await settings(req.b)
    const queue = (await invoices(req.b))
      .filter((i) => !i.pending && !reminderBlock(i, s))
      .sort((a, b) => b.priority - a.priority)
    requireThat(queue.length, 409, 'No overdue invoice is eligible for a new reminder.')
    id = queue[0].id
  }
  const pending = await one(
    "SELECT e.id FROM emails e LEFT JOIN agent_runs r ON r.email_id=e.id WHERE e.business_id=? AND e.invoice_id=? AND e.direction='Incoming' AND (r.id IS NULL OR (e.analysis='Review' AND r.state='Failed')) ORDER BY e.id DESC LIMIT 1",
    [req.b, id],
  )
  res.json(await runAgent(req.b, id, pending ? 'Reply' : 'Manual', pending?.id || null, true))
})
api.get('/invoices', async (req, res) => res.json(await invoices(req.b)))
api.post('/invoices', async (req, res) =>
  res.status(201).json({ id: await tx((db) => createInvoice(db, req.b, req.body)) }),
)
api.post('/invoices/extract', file, async (req, res) => {
  const f = upload(req.file, true)
  const result = await extractPDF(f.bytes)
  const doc = await query(
    "INSERT INTO documents(business_id,name,kind,mime,bytes) VALUES(?,?,'Original',?,?)",
    [req.b, f.name, f.mime, f.bytes],
  )
  res.json({ ...result, document_id: doc.insertId })
})
api.post('/invoices/import', file, async (req, res) => {
  if (req.file) {
    requireThat(req.file.size <= 1024 * 1024, 413, 'CSV limit is 1 MB.')
    let rows
    try {
      rows = parse(req.file.buffer, {
        columns: true,
        bom: true,
        skip_empty_lines: true,
        trim: true,
        max_record_size: 16000,
      })
    } catch {
      throw fail(422, 'Invalid CSV. Use the example column headers.')
    }
    requireThat(rows.length > 0 && rows.length <= 500, 422, 'Include 1 to 500 rows.')
    const existing = new Set((await invoices(req.b)).map((i) => i.number.toLowerCase()))
    const preview = rows.map((row, index) => {
      const valid = invoiceSchema.safeParse({ ...row, confirmed: true })
      let error = valid.success
        ? ''
        : valid.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ')
      const key = (row.number || '').toLowerCase()
      if (existing.has(key)) error = 'Duplicate invoice number.'
      existing.add(key)
      return { row, index: index + 2, error }
    })
    return res.json({ preview })
  }
  const v = z
    .object({ confirmed: z.literal(true), rows: z.array(invoiceSchema).min(1).max(500) })
    .parse(req.body)
  const ids = await tx(async (db) => {
    const result = []
    for (const row of v.rows) result.push(await createInvoice(db, req.b, row))
    return result
  })
  res.status(201).json({ ids })
})
api.get('/invoices/:id', async (req, res) => res.json(await details(req.b, req.params.id)))
api.patch('/invoices/:id', async (req, res) => {
  const v = invoiceSchema.parse(req.body),
    id = req.params.id
  await tx(async (db) => {
    const i = await editable(db, req.b, id)
    requireThat(!i.archived, 409, 'Invoice is archived.')
    requireThat(
      cents(v.total) >= cents(v.opening_paid) + cents(i.verified),
      422,
      'Total must cover verified payments.',
    )
    const history = await one(
      'SELECT (EXISTS(SELECT 1 FROM emails WHERE invoice_id=?) OR EXISTS(SELECT 1 FROM payments WHERE invoice_id=?)) history',
      [id, id],
      db,
    )
    if (history.history)
      requireThat(
        cents(v.total) === cents(i.total) &&
          cents(v.opening_paid) === cents(i.opening_paid) &&
          v.number === i.number,
        409,
        'Invoice number, total and opening payment are locked after communication or payment.',
      )
    await query(
      'UPDATE invoices SET number=?,issued=?,due=?,total=?,opening_paid=?,notes=? WHERE business_id=? AND id=?',
      [v.number, v.issued, v.due, v.total, v.opening_paid, v.notes, req.b, id],
      db,
    )
    await query(
      'UPDATE buyers SET name=?,email=? WHERE business_id=? AND id=?',
      [v.buyer, v.email, req.b, i.buyer_id],
      db,
    )
    await cancelDrafts(db, req.b, id)
    await activity(db, req.b, id, 'invoice_edited', 'Owner updated invoice details.')
    await reminder(db, req.b, id, v.due)
    if (cents(v.total) === cents(v.opening_paid) + cents(i.verified))
      await query(
        "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND invoice_id=? AND state='Pending'",
        [req.b, id],
        db,
      )
  })
  res.json({ ok: true })
})
api.post(
  ['/invoices/:id/archive', '/invoices/:id/pause', '/invoices/:id/resume'],
  async (req, res) => {
    const id = req.params.id,
      action = req.path.split('/').pop()
    await tx(async (db) => {
      const i = await editable(db, req.b, id)
      requireThat(!i.archived, 409, 'Invoice archived.')
      await query(
        action === 'archive'
          ? 'UPDATE invoices SET archived=1 WHERE business_id=? AND id=?'
          : 'UPDATE invoices SET paused=? WHERE business_id=? AND id=?',
        action === 'archive' ? [req.b, id] : [action === 'pause', req.b, id],
        db,
      )
      await cancelDrafts(db, req.b, id)
      if (action === 'archive')
        await query(
          "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND invoice_id=? AND state='Pending'",
          [req.b, id],
          db,
        )
      await activity(db, req.b, id, action, 'Owner selected ' + action + '.')
    })
    res.json({ ok: true })
  },
)
api.post('/invoices/:id/documents', file, async (req, res) => {
  const f = upload(req.file)
  await invoice(req.b, req.params.id)
  await query(
    "INSERT INTO documents(business_id,invoice_id,name,kind,mime,bytes) VALUES(?,?,?,'Evidence',?,?)",
    [req.b, req.params.id, f.name, f.mime, f.bytes],
  )
  res.status(201).json({ ok: true })
})
api.get('/invoices/:id/documents/:doc', async (req, res) => {
  const d = await one(
    'SELECT name,mime,bytes FROM documents WHERE business_id=? AND invoice_id=? AND id=?',
    [req.b, req.params.id, req.params.doc],
  )
  requireThat(d, 404, 'Document not found.')
  if(req.query.preview==='1'&&d.mime==='application/pdf'){
    res.set('Content-Security-Policy',"sandbox; default-src 'none'").set('Content-Disposition','inline').type('pdf').send(d.bytes)
  }else res.attachment(d.name).type(d.mime).send(d.bytes)
})
api.get('/invoices/:id/evidence', async (req, res) =>
  res
    .attachment('Evidence-' + Number(req.params.id) + '.pdf')
    .type('pdf')
    .send(await report(req.b, req.params.id)),
)
api.post('/invoices/:id/payments', file, async (req, res) => {
  const v = payment.parse({
    ...req.body,
    confirmed: req.body.confirmed === true || req.body.confirmed === 'true',
  })
  if (req.file) v.receipt = upload(req.file)
  res.status(201).json(await tx((db) => recordPayment(db, req.b, req.params.id, v)))
})
api.get('/invoices/:id/payments', async (req, res) => {
  await invoice(req.b, req.params.id)
  res.json(
    await query('SELECT * FROM payments WHERE business_id=? AND invoice_id=? ORDER BY id DESC', [
      req.b,
      req.params.id,
    ]),
  )
})
api.post('/tasks/:id/resolve', async (req, res) => {
  await tx(async (db) => {
    const t = await one(
      "SELECT * FROM followup_tasks WHERE business_id=? AND id=? AND kind NOT IN ('Reminder','Commitment')",
      [req.b, req.params.id],
      db,
    )
    requireThat(t, 404, 'Review not found.')
    await invoice(req.b, t.invoice_id, db, true)
    await query(
      "UPDATE followup_tasks SET state='Completed' WHERE business_id=? AND id=?",
      [req.b, t.id],
      db,
    )
    await activity(
      db,
      req.b,
      t.invoice_id,
      'review_resolved',
      t.kind + ' review closed by owner. Balance unchanged.',
    )
  })
  res.json({ ok: true })
})
api.get('/inbox', async (req, res) => {
  const rows = await invoices(req.b)
  const messages = await query(
    'SELECT e.invoice_id,e.body,e.created_at FROM emails e INNER JOIN (SELECT invoice_id,MAX(id) id FROM emails WHERE business_id=? GROUP BY invoice_id) latest ON e.id=latest.id',
    [req.b],
  )
  const byInvoice = new Map(messages.map((m) => [m.invoice_id, m]))
  res.json(
    rows
      .filter((i) => byInvoice.has(i.id) || i.pending || i.clarify || i.disputed || i.verifying)
      .map((i) => ({ ...i, latest: byInvoice.get(i.id) }))
      .sort((a, b) =>
        String(b.latest?.created_at || b.created_at).localeCompare(
          String(a.latest?.created_at || a.created_at),
        ),
      ),
  )
})
api.get('/inbox/:id', async (req, res) => res.json(await details(req.b, req.params.id)))
api.post('/inbox/sync', async (req, res) => {
  const s = await settings(req.b)
  if (mode(s) === 'Simulated')
    return res.json({
      summary: 'Simulation is up to date. Use a conversation to add a buyer reply.',
    })
  res.json(await syncInbox(req.b))
})
api.post('/inbox/:id/reply', async (req, res) => {
  const s = await settings(req.b)
  requireThat(mode(s) === 'Simulated', 403, 'Simulated transport only.')
  const body = z.string().trim().min(1).max(12000).parse(req.body.body)
  const i = await invoice(req.b, req.params.id)
  requireThat(!i.archived, 409, 'Invoice archived.')
  const eid = await tx((db) =>
    persistIncoming(db, req.b, i.id, {
      address: i.email,
      subject: 'Re: ' + i.number,
      body,
      messageId: randomUUID(),
      transport: 'Simulated',
    }),
  )
  let summary = 'Simulated reply saved.'
  if (s.active && i.financial !== 'Paid') {
    try {
      summary += ' ' + (await runAgent(req.b, i.id, 'Reply', eid)).summary
    } catch (e) {
      summary += ' ' + (e.status ? e.message : 'Analysis requires review.')
    }
  }
  res.status(201).json({ summary })
})
api.post('/approvals/:id/reconcile', async (req, res) => {
  const v = z
    .object({
      confirmed: z.literal(true),
      outcome: z.enum(['Found in Sent', 'No submission found']),
    })
    .parse(req.body)
  await tx(async (db) => {
    const d = await one(
      "SELECT a.* FROM approvals a WHERE a.business_id=? AND a.id=? AND (a.state='Uncertain' OR (a.state='Sending' AND a.updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 5 MINUTE))) FOR UPDATE",
      [req.b, req.params.id],
      db,
    )
    requireThat(d, 409, 'No uncertain submission is ready for review.')
    await invoice(req.b, d.invoice_id, db, true)
    await query(
      'INSERT INTO email_reconciliations(approval_id,business_id,outcome) VALUES(?,?,?)',
      [d.id, req.b, v.outcome],
      db,
    )
    if (v.outcome === 'Found in Sent') {
      await query(
        "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id,document_id) VALUES(?,?,'Outgoing','Gmail',?,?,?,?,?)",
        [
          req.b,
          d.invoice_id,
          d.address,
          d.subject,
          d.body,
          d.smtp_result || '<' + randomUUID() + '@duespilot.local>',
          d.document_id,
        ],
        db,
      )
      await query(
        "UPDATE approvals SET state='Uncertain' WHERE id=? AND business_id=?",
        [d.id, req.b],
        db,
      )
    } else
      await query(
        "UPDATE approvals SET state='Cancelled' WHERE id=? AND business_id=?",
        [d.id, req.b],
        db,
      )
    await activity(
      db,
      req.b,
      d.invoice_id,
      'email_reconciled',
      'Owner checked the Sent mailbox. ' + v.outcome + '.',
    )
  })
  res.json({ ok: true })
})
api.post('/approvals/:id/approve', async (req, res) =>
  res.json(await approve(req.b, req.params.id, z.number().int().parse(req.body.version))),
)
api.patch('/approvals/:id/draft', async (req, res) => {
  const v = z
    .object({
      subject: z
        .string()
        .trim()
        .min(1)
        .max(250)
        .regex(/^[^\r\n]+$/),
      body: z.string().trim().min(1).max(6000),
      version: z.number().int(),
    })
    .parse(req.body)
  const r = await query(
    "UPDATE approvals SET subject=?,body=?,version=version+1 WHERE business_id=? AND id=? AND state='Pending' AND version=?",
    [v.subject, v.body, req.b, req.params.id, v.version],
  )
  requireThat(r.affectedRows, 409, 'Draft changed. Reload it.')
  res.json({ ok: true })
})
api.post('/approvals/:id/reject', async (req, res) => {
  const r = await query(
    "UPDATE approvals SET state='Rejected',version=version+1 WHERE business_id=? AND id=? AND state='Pending' AND version=?",
    [req.b, req.params.id, req.body.version || 0],
  )
  requireThat(r.affectedRows, 409, 'Draft changed. Reload it.')
  res.json({ ok: true })
})
export default api
