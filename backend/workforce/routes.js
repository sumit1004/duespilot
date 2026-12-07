import { Router } from 'express'
import multer from 'multer'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import cron from 'node-cron'
import { readInstruction, checkedInterpretation } from './instructions.js'
import { tx, query, one, requireThat, exclusive } from '../db.js'
import { callGeminiWithGuards } from '../ai.js'
import {
  templates,
  headers,
  decimal,
  templateFile,
  parseSheet,
  preview,
  localMinute,
} from './domain.js'
import {
  settings,
  workers,
  saveWorkers,
  message,
  campaign,
  pay,
  payroll,
  channel,
  log,
  tickRules,
  deliverOne,
} from './service.js'
import { capabilities } from './providers.js'
const api = Router(),
  upload = multer({
    limits: { fileSize: 3 * 1024 * 1024, files: 1 },
    storage: multer.memoryStorage(),
  }).single('file')
const policy = z.object({
  autopilot: z.boolean(),
  paused: z.boolean(),
  welcome: z.boolean(),
  meeting: z.boolean(),
  deadline: z.boolean(),
  salary_notice: z.boolean(),
  owner_notice: z.boolean(),
  timezone: z
    .string()
    .max(60)
    .refine((v) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: v })
        return true
      } catch {
        return false
      }
    }, 'Select a valid IANA timezone.')
    .optional(),
  channel,
})
api.get('/', async (req, res) => {
  const b = req.b,
    s = await settings(b),
    ws = await workers(b),
    period = localMinute(s.timezone).slice(0, 7)
  const ledger = await query(
    'SELECT p.*,w.name FROM workforce_payroll p JOIN workforce_workers w ON w.id=p.worker_id WHERE p.business_id=? ORDER BY period DESC,due,name',
    [b],
  )
  const payments = await query(
    'SELECT x.id,x.amount,x.reference,x.received,w.name,p.period FROM workforce_salary_payments x JOIN workforce_payroll p ON p.id=x.payroll_id JOIN workforce_workers w ON w.id=p.worker_id WHERE x.business_id=? ORDER BY x.id DESC LIMIT 100',
    [b],
  )
  const current = ledger.filter((p) => p.period === period),
    sum = (list, k) => String(list.reduce((n, x) => n + BigInt(x[k]), 0n))
  const paid = sum(current, 'paid')
  const deliveries = await query(
    'SELECT r.id,r.state,r.detail,r.next_at,r.body,n.title,n.channel,n.rule_name,w.name FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id LEFT JOIN workforce_workers w ON w.id=r.worker_id WHERE r.business_id=? ORDER BY r.id DESC LIMIT 200',
    [b],
  )
  const reminders = await query(
    'SELECT id,spec,next_local,frequency,active FROM workforce_reminders WHERE business_id=? AND active=1 ORDER BY next_local',
    [b],
  )
  res.json({
    settings: Object.fromEntries(Object.keys(policy.shape).map((k) => [k, s[k]])),
    providers: capabilities(s),
    workers: ws.map((w) => ({ ...w, salary: decimal(BigInt(w.salary_paise)) })),
    period,
    ledger,
    payments,
    deliveries,
    reminders: reminders.map((r) => ({
      ...r,
      spec: typeof r.spec === 'string' ? JSON.parse(r.spec) : r.spec,
    })),
    activity: await query(
      'SELECT description,created_at FROM workforce_activity WHERE business_id=? ORDER BY id DESC LIMIT 12',
      [b],
    ),
    metrics: {
      total: ws.length,
      active: ws.filter((w) => w.active).length,
      expense: sum(
        ws.filter((w) => w.active),
        'salary_paise',
      ),
      paid,
      pending: String(BigInt(sum(current, 'amount')) - BigInt(paid)),
      scheduled: reminders.length,
    },
    templates,
    headers,
  })
})
api.post('/workers', async (req, res) => res.status(201).json(await saveWorkers(req.b, [req.body])))
api.patch('/workers/:id', async (req, res) =>
  res.json(
    await saveWorkers(req.b, [req.body], z.coerce.number().int().positive().parse(req.params.id)),
  ),
)
api.get('/template', (_req, res) => res.attachment('DuesPilot workers.xlsx').send(templateFile()))
api.post('/preview', upload, async (req, res) => {
  let rows
  try {
    rows = parseSheet(req.file)
  } catch (e) {
    requireThat(
      false,
      422,
      e.status ? e.message : 'Unable to read the file. Use the worker template.',
    )
  }
  res.json({ rows: preview(rows, await workers(req.b)) })
})
api.post('/validate', async (req, res) =>
  res.json({
    rows: preview(
      z.array(z.record(z.string(), z.unknown())).min(1).max(1000).parse(req.body.rows),
      await workers(req.b),
    ),
  }),
)
api.post('/import', async (req, res) =>
  res
    .status(201)
    .json(
      await saveWorkers(
        req.b,
        z.array(z.record(z.string(), z.unknown())).min(1).max(1000).parse(req.body.rows),
      ),
    ),
)
api.patch('/settings', async (req, res) => {
  const v = policy.partial().strict().parse(req.body)
  requireThat(Object.keys(v).length, 422, 'Select a workforce setting.')
  await tx(async (db) => {
    await settings(req.b, db, true)
    await query(
      'UPDATE workforce_settings SET ' +
        Object.keys(v)
          .map((k) => k + '=?')
          .join(',') +
        ' WHERE business_id=?',
      [...Object.values(v), req.b],
      db,
    )
    await log(
      db,
      req.b,
      v.paused ? 'Workforce emergency pause enabled.' : 'Workforce rules updated.',
    )
  })
  res.json({ ok: true })
})
api.post('/payroll', async (req, res) =>
  res.json(await tx(async (db) => payroll(db, await settings(req.b, db, true)))),
)
api.post('/payroll/:id/payment', async (req, res) =>
  res.status(201).json(await pay(req.b, req.params.id, req.body)),
)
const timing = z.object({
  at: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/)
    .refine(
      (v) =>
        z.iso.date().safeParse(v.slice(0, 10)).success &&
        v.slice(11) <= '23:59' &&
        Number(v.slice(14)) < 60,
    ),
  frequency: z.enum(['once', 'daily', 'weekly', 'monthly']).default('once'),
})
export async function notify(b, raw) {
  const v = message.parse(raw)
  return tx(async (db) => {
    const s = await settings(b, db, true)
    if (!raw.at) return campaign(db, s, v)
    const previous = await one(
      'SELECT id FROM workforce_reminders WHERE business_id=? AND request_key=?',
      [b, v.key],
      db,
    )
    if (previous) return { id: previous.id, scheduled: true, duplicate: true }
    const t = timing.parse(raw)
    requireThat(t.at > localMinute(s.timezone), 422, 'Choose a future workspace time.')
    requireThat(capabilities(s)[v.channel], 409, 'Connect the selected provider first.')
    const eligible = (await workers(b, db)).filter(
      (w) =>
        v.ids.includes(w.id) &&
        w.active &&
        w.consent &&
        (v.channel === 'email' ? w.email : w.mobile),
    )
    requireThat(eligible.length, 422, 'No eligible recipients.')
    v.ids = eligible.map((w) => w.id)
    requireThat(v.channel !== 'cloud' || !v.body, 422, 'Choose an approved WhatsApp template.')
    const created = await query(
      'INSERT INTO workforce_reminders(business_id,request_key,spec,next_local,anchor_day,frequency) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)',
      [b, v.key, JSON.stringify(v), t.at, Number(t.at.slice(8, 10)), t.frequency],
      db,
    )
    const rule = ['meeting', 'deadline'].includes(v.template) ? v.template : 'scheduled'
    await campaign(
      db,
      s,
      { ...v, key: 'reminder:' + created.insertId + ':' + t.at, scheduled: t.at },
      rule,
      true,
    )
    await log(db, b, 'Scheduled ' + v.title + ' for ' + t.at + ' ' + s.timezone + '.')
    return { count: v.ids.length, scheduled: true }
  })
}
api.post('/notifications', async (req, res) => res.status(201).json(await notify(req.b, req.body)))
api.post('/reminders/:id/cancel', async (req, res) => {
  await tx(async (db) => {
    const s = await settings(req.b, db, true)
    const id = z.coerce.number().int().positive().parse(req.params.id)
    await query(
      'UPDATE workforce_reminders SET active=0 WHERE business_id=? AND id=?',
      [req.b, id],
      db,
    )
    await query(
      "UPDATE workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id SET r.state='Cancelled' WHERE r.business_id=? AND n.request_key LIKE ? AND r.state IN ('Scheduled','Queued','Manual send required')",
      [req.b, 'reminder:' + id + ':%'],
      db,
    )
  })
  res.json({ ok: true })
})
api.post('/deliveries/:id/cancel', async (req, res) => {
  const r = await query(
    "UPDATE workforce_notification_recipients SET state='Cancelled' WHERE business_id=? AND id=? AND state IN ('Scheduled','Queued','Manual send required')",
    [req.b, req.params.id],
  )
  requireThat(r.affectedRows, 409, 'Delivery is no longer cancellable.')
  res.json({ ok: true })
})
api.post('/deliveries/:id/manual', async (req, res) => {
  const s = await settings(req.b),
    r = await one(
      "SELECT r.*,n.rule_name,w.mobile,w.active,w.consent FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id JOIN workforce_workers w ON w.id=r.worker_id WHERE r.business_id=? AND r.id=? AND state='Manual send required'",
      [req.b, req.params.id],
    )
  requireThat(
    r &&
      r.active &&
      r.consent &&
      r.mobile === r.destination &&
      !s.paused &&
      (r.rule_name === 'explicit' || (s.autopilot&&(!Object.hasOwn(s,r.rule_name)||s[r.rule_name]))),
    409,
    'Manual send is no longer eligible.',
  )
  res.json({ url: 'https://wa.me/' + r.mobile.slice(1) + '?text=' + encodeURIComponent(r.body) })
})
api.post(
  '/assistant',
  rateLimit({
    windowMs: 60000,
    limit: 6,
    message: { error: 'Please wait before another assistant request.' },
  }),
  async (req, res) => {
    const { instruction, key } = z
        .object({ instruction: z.string().trim().min(3).max(600), key: z.uuid() })
        .parse(req.body),
      b = req.b,
      s = await settings(b)
    if (/^(show|list|what).*pending salar/i.test(instruction)) {
      const r = await one(
        'SELECT COALESCE(SUM(amount-paid),0) pending FROM workforce_payroll WHERE business_id=? AND period=?',
        [b, localMinute(s.timezone).slice(0, 7)],
      )
      return res.json({ summary: 'Pending salaries this month: INR ' + decimal(BigInt(r.pending)) })
    }
    const parsed = readInstruction(instruction, await workers(b), localMinute(s.timezone))
    let plan = parsed
    if (parsed.phrase)
      plan = await exclusive('workforce-instruction-' + b, async () => {
        const budget = await one(
          "SELECT COUNT(*) n FROM ai_requests WHERE business_id=? AND operation='workforce_instruction' AND created_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY",
          [b],
        )
        requireThat(
          budget.n < 12,
          429,
          'Workforce AI daily limit reached. Use the notification composer.',
        )
        const { response } = await callGeminiWithGuards({
          businessId: b,
          operation: 'workforce_instruction',
          allowFallback: false,
          contents: JSON.stringify({ messageRequest: parsed.phrase }),
          config: {
            systemInstruction:
              'Choose the appropriate standard worker notification template. For a custom message, copy a verbatim contiguous substring of messageRequest into body, excluding the instruction itself. Use question for ambiguity or requests to change records. Do not add facts.',
            responseMimeType: 'application/json',
            responseJsonSchema: {
              type: 'object',
              properties: {
                template: { type: 'string', enum: Object.keys(templates) },
                body: { type: 'string' },
                question: { type: 'string' },
              },
              required: ['template', 'body', 'question'],
            },
            maxOutputTokens: 350,
          },
        })
        return { ...parsed, ...checkedInterpretation(JSON.parse(response.text), parsed.phrase) }
      })
    const result = await notify(b, { ...plan, key, channel: s.channel, frequency: 'once' })
    res.json({
      summary: result.scheduled
        ? 'Reminder scheduled.'
        : result.duplicate
          ? 'Already queued.'
          : 'Queued for ' + result.count + ' eligible worker(s).',
    })
  },
)
export default api
export function startWorkforceJobs() {
  let running = false,
    stopping = false
  const job = cron.schedule('*/10 * * * * *', async () => {
    if (running || stopping) return
    running = true
    try {
      await query(
        "UPDATE workforce_notification_recipients SET state='Delivery uncertain',detail='Interrupted submission. Check provider records.' WHERE state='Processing' AND updated_at<UTC_TIMESTAMP()-INTERVAL 5 MINUTE",
      )
      for (const { business_id: b } of await query(
        'SELECT business_id FROM workforce_settings WHERE autopilot=1 AND paused=0',
      )) {
        try {
          await tickRules(b)
        } catch (e) {
          console.error('Workforce rules check failed for workspace', b, e.code || e.name)
        }
      }
      for (let n = 0; n < 6 && !stopping; n++) if (!(await deliverOne())) break
    } catch {
      console.error('Workforce queue check failed.')
    } finally {
      running = false
    }
  })
  return {
    async stop() {
      stopping = true
      await job.stop()
      while (running) await new Promise((r) => setTimeout(r, 100))
    },
  }
}
