import { Router } from 'express'
import multer from 'multer'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import cron from 'node-cron'
import { readInstruction, checkedInterpretation } from './instructions.js'
import { env, tx, query, one, requireThat, exclusive } from '../db.js'
import { callGeminiWithGuards } from '../ai.js'
import {
  templates,
  headers,
  decimal,
  phone,
  templateFile,
  parseSheet,
  preview,
  localMinute,
  scheduledUtc,
} from './domain.js'
import {
  settings,
  workers,
  saveWorkers,
  deleteWorker,
  message,
  campaign,
  pay,
  payroll,
  channel,
  log,
  tickRules,
  deliverOne,
  retryFailedRecipient,
  reconcilePausedWhatsAppJobs,
} from './service.js'
import {
  capabilities,
  sealSecret,
  openSecret,
  resolveCloudConfig,
  verifyCloudConnection,
  sendCloudTemplateMessage,
} from './providers.js'
import {
  saveAttachment,
  deleteUnusedAttachment,
  cleanupExpiredWorkforceAttachments,
} from './attachments.js'
import {
  getSessionStatus,
  getSessionQr,
  initSession,
  disconnectSession,
  resetSession,
} from './whatsappWeb.js'
const api = Router(),
  upload = multer({
    limits: { fileSize: 3 * 1024 * 1024, files: 1 },
    storage: multer.memoryStorage(),
  }).single('file'),
  attachmentUpload = multer({
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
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
    nowLocal = localMinute(s.timezone),
    dayLocal = nowLocal.slice(0, 10),
    period = nowLocal.slice(0, 7)
  const ledger = await query(
    'SELECT p.*,w.name FROM workforce_payroll p JOIN workforce_workers w ON w.id=p.worker_id WHERE p.business_id=? ORDER BY period DESC,due,name',
    [b],
  )
  const payments = await query(
    'SELECT x.id,x.amount,x.reference,x.received,w.name,p.period FROM workforce_salary_payments x JOIN workforce_payroll p ON p.id=x.payroll_id JOIN workforce_workers w ON w.id=p.worker_id WHERE x.business_id=? ORDER BY x.id DESC LIMIT 100',
    [b],
  )
  const current = ledger.filter((p) => p.period === period),
    currentWorkerIds = new Set(current.map((p) => p.worker_id)),
    sum = (list, k) => String(list.reduce((n, x) => n + BigInt(x[k]), 0n))
  const paid = sum(current, 'paid'),
    generated = sum(current, 'amount'),
    upcoming = sum(
      ws.filter(
        (w) =>
          w.active &&
          BigInt(w.salary_paise) > 0n &&
          (!w.joined || String(w.joined).slice(0, 10) <= dayLocal) &&
          !currentWorkerIds.has(w.id),
      ),
      'salary_paise',
    )
  const deliveries = await query(
    'SELECT r.id,r.notification_id,r.worker_id,r.destination,r.state,r.detail,r.provider_id,r.attempts,r.next_at,r.submitted_at,r.delivered_at,r.read_at,r.updated_at,r.body,n.title,n.template,n.body AS campaign_body,n.channel,n.rule_name,n.attachment_id,n.run_at,n.created_at,w.name,a.name AS attachment_name,a.mime AS attachment_mime,a.size_bytes AS attachment_size FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id LEFT JOIN workforce_workers w ON w.id=r.worker_id LEFT JOIN workforce_attachments a ON a.business_id=n.business_id AND a.id=n.attachment_id WHERE r.business_id=? ORDER BY n.id DESC,r.id ASC LIMIT 300',
    [b],
  )
  const campaignMap = new Map()
  for (const row of deliveries) {
    let camp = campaignMap.get(row.notification_id)
    if (!camp) {
      camp = {
        id: row.notification_id,
        title: row.title,
        template: row.template,
        body: row.campaign_body || row.body,
        channel: row.channel,
        rule_name: row.rule_name,
        attachment: row.attachment_id
          ? {
              id: row.attachment_id,
              name: row.attachment_name || 'Attachment',
              mime: row.attachment_mime || '',
              size_bytes: row.attachment_size || 0,
            }
          : null,
        run_at: row.run_at,
        created_at: row.created_at || row.run_at,
        counts: {
          selected: 0,
          scheduled: 0,
          queued: 0,
          processing: 0,
          submitted: 0,
          sent: 0,
          delivered: 0,
          read: 0,
          failed: 0,
          paused: 0,
          manual: 0,
          uncertain: 0,
          cancelled: 0,
        },
        recipients: [],
      }
      campaignMap.set(row.notification_id, camp)
    }
    camp.counts.selected++
    const key =
      row.state === 'Manual send required'
        ? 'manual'
        : row.state === 'Delivery uncertain'
          ? 'uncertain'
          : row.state.toLowerCase()
    if (Object.hasOwn(camp.counts, key)) camp.counts[key]++
    camp.recipients.push({
      id: row.id,
      worker_id: row.worker_id,
      name: row.name || 'Workspace owner',
      destination: row.destination,
      body: row.body,
      state: row.state,
      detail: row.detail,
      provider_id: row.provider_id,
      attempts: row.attempts,
      next_at: row.next_at,
      submitted_at: row.submitted_at,
      delivered_at: row.delivered_at,
      read_at: row.read_at,
      updated_at: row.updated_at,
    })
  }
  const reminders = await query(
    'SELECT id,spec,next_local,frequency,active FROM workforce_reminders WHERE business_id=? AND active=1 ORDER BY next_local',
    [b],
  )
  const whatsapp = await getSessionStatus(b, s)
  res.json({
    settings: Object.fromEntries(Object.keys(policy.shape).map((k) => [k, s[k]])),
    providers: capabilities(s),
    whatsapp,
    workers: ws.map((w) => ({ ...w, salary: decimal(BigInt(w.salary_paise)) })),
    period,
    ledger,
    payments,
    deliveries,
    campaigns: [...campaignMap.values()].slice(0, 50),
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
      generated,
      generatedCount: current.length,
      payrollGenerated: current.length > 0,
      paid,
      pending: String(BigInt(generated) - BigInt(paid)),
      upcoming,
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
api.delete('/workers/:id', async (req, res) =>
  res.json(await deleteWorker(req.b, z.coerce.number().int().positive().parse(req.params.id))),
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
api.patch('/reminders/:id', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id)
  const { at, frequency, previous, previousFrequency } = timing.extend({
    previous: timing.shape.at,
    previousFrequency: timing.shape.frequency,
  }).parse(req.body)
  await tx(async db => {
    const b = req.b
    const s = await settings(b, db, true)
    requireThat(at > localMinute(s.timezone), 422, 'Choose a future workspace time.')
    const row = await one(
      'SELECT next_local,frequency FROM workforce_reminders WHERE business_id=? AND id=? AND active=1 FOR UPDATE',
      [b,id],db,
    )
    requireThat(row && row.next_local===previous && row.frequency===previousFrequency,409,'This reminder changed. Refresh and try again.')
    const prefix = 'reminder:' + id + ':'
    const runAt = scheduledUtc(at, s.timezone)
    const job = await one(
      'SELECT id FROM workforce_notifications WHERE business_id=? AND request_key=? FOR UPDATE',
      [b, prefix + previous], db,
    )
    if (job) {
      await query('UPDATE workforce_notifications SET request_key=?,run_at=? WHERE business_id=? AND id=?',
        [prefix + at,runAt,b,job.id],db)
      await query("UPDATE workforce_notification_recipients SET next_at=? WHERE business_id=? AND notification_id=? AND state='Scheduled'",
        [runAt,b,job.id],db)
    }
    await query('UPDATE workforce_reminders SET next_local=?,anchor_day=?,frequency=? WHERE business_id=? AND id=?',
      [at,Number(at.slice(8,10)),frequency,b,id],db)
    await log(db,b,'Updated reminder '+id+' to '+at+' '+s.timezone+' ('+frequency+').')
  })
  res.json({summary:'Reminder schedule updated.'})
})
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
    "UPDATE workforce_notification_recipients SET state='Cancelled' WHERE business_id=? AND id=? AND state IN ('Scheduled','Queued','Paused','Manual send required')",
    [req.b, req.params.id],
  )
  requireThat(r.affectedRows, 409, 'Delivery is no longer cancellable.')
  res.json({ ok: true })
})
api.post('/attachments', attachmentUpload, async (req, res) => {
  res.status(201).json(await saveAttachment(req.b, req.file))
})
api.delete('/attachments/:id', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id)
  res.json(await deleteUnusedAttachment(req.b, id))
})
api.get('/whatsapp/status', async (req, res) => {
  await settings(req.b)
  res.json(await getSessionStatus(req.b))
})
api.get('/whatsapp/qr', async (req, res) => {
  await settings(req.b)
  res.json(await getSessionQr(req.b))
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
api.post('/deliveries/:id/retry', async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id)
  const out = await retryFailedRecipient(req.b, id)
  res.json({ ok: true, ...out })
})
async function settleWhatsAppInit(promise, businessId, settleMs = 250) {
  await Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, settleMs)),
  ])
  return getSessionStatus(businessId)
}
api.post('/whatsapp/connect', async (req, res) => {
  if (!req.body || !Object.hasOwn(req.body, 'phone_id')) {
    await settings(req.b)
    const wa = await settleWhatsAppInit(initSession(req.b), req.b)
    return res.json({ ok: true, whatsapp: wa })
  }
  const body = z
    .object({
      phone_id: z.string().trim().regex(/^\d{5,32}$/, 'Enter a valid numeric Meta Phone Number ID.'),
      business_account_id: z.string().trim().max(64).optional().default(''),
      token: z.string().trim().max(2048).optional().default(''),
      version: z.string().trim().regex(/^v\d+\.\d+$/, 'Enter an API version like v21.0.').default('v21.0'),
      template_prefix: z.string().trim().regex(/^[a-z0-9_]{1,40}$/i, 'Use letters, numbers, or underscores.').default('duespilot_'),
      verify_token: z.string().trim().max(128).optional().default(''),
      app_secret: z.string().trim().max(256).optional().default(''),
    })
    .parse(req.body)
  const existing = await settings(req.b)
  const envMatches =
    String(req.b) === String(env.WORKFORCE_WA_BUSINESS_ID || '') && env.WORKFORCE_WA_TOKEN
  const token =
    body.token ||
    openSecret(existing.wa_token_enc) ||
    (envMatches ? env.WORKFORCE_WA_TOKEN : '')
  requireThat(token && token.length >= 10, 422, 'Enter a valid Meta Cloud API Access Token.')
  try {
    const verified = await verifyCloudConnection({
      phoneId: body.phone_id,
      token,
      version: body.version,
    })
    const appSecretEnc = body.app_secret
      ? sealSecret(body.app_secret)
      : existing.wa_app_secret_enc || null
    const verifyTok = body.verify_token || existing.wa_verify_token || null
    await tx(async (db) => {
      await query(
        `UPDATE workforce_settings
         SET wa_connected=1,wa_disconnected=0,wa_business_account_id=?,wa_phone_id=?,
             wa_display_number=?,wa_verified_name=?,wa_version=?,wa_template_prefix=?,
             wa_token_enc=?,wa_verify_token=?,wa_app_secret_enc=?,wa_last_checked_at=UTC_TIMESTAMP(),wa_last_error=''
         WHERE business_id=?`,
        [
          body.business_account_id || null,
          body.phone_id,
          verified.displayNumber || null,
          verified.verifiedName || null,
          body.version,
          body.template_prefix,
          sealSecret(token),
          verifyTok,
          appSecretEnc,
          req.b,
        ],
        db,
      )
      await log(
        db,
        req.b,
        `Connected WhatsApp Business Platform (${verified.displayNumber || body.phone_id}).`,
      )
    })
    const updated = await settings(req.b)
    res.json({ ok: true, whatsapp: capabilities(updated).whatsapp, verified })
  } catch (err) {
    await query(
      'UPDATE workforce_settings SET wa_last_checked_at=UTC_TIMESTAMP(),wa_last_error=? WHERE business_id=?',
      [String(err.message || 'Verification failed').slice(0, 300), req.b],
    ).catch(() => {})
    throw err
  }
})
api.post('/whatsapp/reset', async (req, res) => {
  await settings(req.b)
  const wa = await settleWhatsAppInit(resetSession(req.b), req.b)
  res.json({ ok: true, whatsapp: wa })
})
api.post('/whatsapp/reconnect', async (req, res) => {
  const existing = await settings(req.b)
  const unblocked = { ...existing, wa_disconnected: 0, wa_connected: existing.wa_phone_id && existing.wa_token_enc ? 1 : existing.wa_connected }
  const cfg = resolveCloudConfig(unblocked)
  requireThat(
    cfg,
    409,
    'No saved WhatsApp Business Platform configuration found. Enter Phone Number ID and Access Token to connect.',
  )
  try {
    const verified = await verifyCloudConnection({
      phoneId: cfg.phoneId,
      token: cfg.token,
      version: cfg.version,
    })
    await tx(async (db) => {
      await query(
        `UPDATE workforce_settings
         SET wa_connected=?,wa_disconnected=0,wa_display_number=?,wa_verified_name=?,wa_last_checked_at=UTC_TIMESTAMP(),wa_last_error=''
         WHERE business_id=?`,
        [
          cfg.source === 'workspace' ? 1 : existing.wa_connected ? 1 : 0,
          verified.displayNumber || existing.wa_display_number || null,
          verified.verifiedName || existing.wa_verified_name || null,
          req.b,
        ],
        db,
      )
      await log(db, req.b, `Verified WhatsApp Business Platform (${verified.displayNumber || cfg.phoneId}).`)
    })
    const updated = await settings(req.b)
    res.json({ ok: true, whatsapp: capabilities(updated).whatsapp, verified })
  } catch (err) {
    await query(
      'UPDATE workforce_settings SET wa_last_checked_at=UTC_TIMESTAMP(),wa_last_error=? WHERE business_id=?',
      [String(err.message || 'Verification failed').slice(0, 300), req.b],
    ).catch(() => {})
    throw err
  }
})
api.post('/whatsapp/disconnect', async (req, res) => {
  if (!req.body || !Object.hasOwn(req.body, 'clearCredentials')) {
    await settings(req.b)
    const wa = await disconnectSession(req.b)
    return res.json({ ok: true, whatsapp: wa })
  }
  const { clearCredentials } = z
    .object({ clearCredentials: z.boolean().optional().default(false) })
    .parse(req.body || {})
  await tx(async (db) => {
    await settings(req.b, db, true)
    if (clearCredentials) {
      await query(
        "UPDATE workforce_settings SET wa_connected=0,wa_disconnected=1,wa_token_enc=NULL,wa_app_secret_enc=NULL,wa_display_number=NULL,wa_verified_name=NULL,wa_last_error='' WHERE business_id=?",
        [req.b],
        db,
      )
    } else {
      await query(
        'UPDATE workforce_settings SET wa_connected=0,wa_disconnected=1 WHERE business_id=?',
        [req.b],
        db,
      )
    }
    await log(db, req.b, 'Disconnected WhatsApp Business Platform automatic sender.')
  })
  const updated = await settings(req.b)
  res.json({ ok: true, whatsapp: capabilities(updated).whatsapp })
})
api.post('/whatsapp/test', async (req, res) => {
  const body = z
    .object({
      worker_id: z.coerce.number().int().positive().optional(),
      mobile: z.string().trim().max(24).optional().default(''),
      template_name: z.string().trim().regex(/^[a-z0-9_]{2,64}$/i, 'Invalid template name.').default('hello_world'),
      language_code: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default('en_US'),
    })
    .parse(req.body || {})
  const s = await settings(req.b)
  const cfg = resolveCloudConfig(s)
  requireThat(cfg, 409, 'Connect WhatsApp Business Platform before sending a test message.')
  let targetMobile = ''
  let targetName = 'Authorized contact'
  let targetDept = 'General'
  if (body.worker_id) {
    const w = await one(
      'SELECT id,name,department,mobile,active,consent FROM workforce_workers WHERE business_id=? AND id=?',
      [req.b, body.worker_id],
    )
    requireThat(w && w.active && w.consent && w.mobile, 422, 'Selected worker must be active, consented, and have a valid mobile number.')
    targetMobile = w.mobile
    targetName = w.name
    targetDept = w.department || 'General'
  } else {
    targetMobile = phone(body.mobile)
    requireThat(
      /^\+[1-9]\d{7,14}$/.test(targetMobile) && (!targetMobile.startsWith('+91') || /^\+91[6-9]\d{9}$/.test(targetMobile)),
      422,
      'Select an authorized worker or enter a valid E.164 mobile number.',
    )
  }
  const tplBase = body.template_name
  const isDefaultTpl = tplBase === 'hello_world'
  const tplShort = tplBase.startsWith(cfg.prefix || 'duespilot_')
    ? tplBase.slice((cfg.prefix || 'duespilot_').length)
    : tplBase
  const tplDef = !isDefaultTpl ? templates[tplShort]?.[body.language_code.startsWith('hi') ? 1 : 0] : null
  const params = tplDef
    ? [...tplDef.matchAll(/\{(name|department|company)\}/g)].map(([, k]) => ({
        type: 'text',
        text: k === 'company' ? s.company : k === 'department' ? targetDept : targetName,
      }))
    : []
  const messageId = await sendCloudTemplateMessage(cfg, {
    toMobile: targetMobile,
    templateName: body.template_name,
    languageCode: body.language_code,
    parameters: params,
  })
  await log(undefined, req.b, `Sent WhatsApp Cloud test (${body.template_name}) -> ${messageId}.`).catch(() => {})
  res.json({ ok: true, messageId, to: targetMobile, templateName: body.template_name, status: 'Submitted' })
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
    if (req.demo && !/^(?:show|list) (?:open )?tasks$|^(?:show pending salaries|pending salary|payroll status|show workers)$/i.test(instruction.trim()))
      return res.status(403).json({ error: 'Demo Copilot supports read-only sample instructions only.' })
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
import {operationsTick,maintainOperations} from '../operations.js'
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
      await cleanupExpiredWorkforceAttachments()
      await maintainOperations().catch(e=>console.error('Operations maintenance failed',e.code||e.name))
      for (const { business_id: b } of await query(
        'SELECT s.business_id FROM workforce_settings s JOIN businesses b ON b.id=s.business_id WHERE s.autopilot=1 AND s.paused=0 AND b.demo=0',
      )) {
        try {
          await tickRules(b)
          await operationsTick(b)
        } catch (e) {
          console.error('Workforce rules check failed for workspace', b, e.code || e.name)
        }
      }
      for (const { business_id: b } of await query(
        "SELECT DISTINCT r.business_id FROM workforce_notification_recipients r JOIN businesses b ON b.id=r.business_id WHERE r.state='Paused' AND b.demo=0",
      )) {
        await reconcilePausedWhatsAppJobs(b).catch(() => {})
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
