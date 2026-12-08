import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { env, query, one, tx, requireThat } from '../db.js'
import {
  templates,
  render,
  worker,
  preview,
  cents,
  decimal,
  localMinute,
  scheduledUtc,
  nextDate,
} from './domain.js'
import { money } from '../domain.js'
import { capabilities, submit } from './providers.js'
import { getAttachmentForBusiness, assertAttachmentSafeForRecipients } from './attachments.js'
export const channel = z.enum(['email', 'manual', 'cloud', 'whatsapp_web'])
export const message = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[^\r\n]+$/),
  template: z.enum(Object.keys(templates)),
  body: z.string().trim().max(3000).default(''),
  channel,
  attachment_id: z.number().int().positive().nullable().optional().default(null),
  ids: z.array(z.number().int().positive()).min(1).max(1000),
  key: z.uuid(),
})
export async function settings(b, db, lock = false) {
  await query(
    'INSERT INTO workforce_settings(business_id,timezone) VALUES(?,?) ON DUPLICATE KEY UPDATE business_id=workforce_settings.business_id',
    [b, env.APP_TIMEZONE || 'Asia/Kolkata'],
    db,
  )
  return one(
    'SELECT s.*,b.name company,b.mailbox,b.demo FROM workforce_settings s JOIN businesses b ON b.id=s.business_id WHERE s.business_id=?' +
      (lock ? ' FOR UPDATE OF s' : ''),
    [b],
    db,
  )
}
export const log = (db, b, text) =>
  query('INSERT INTO workforce_activity(business_id,description) VALUES(?,?)', [b, text], db)
export const workers = (b, db) =>
  query('SELECT * FROM workforce_workers WHERE business_id=? ORDER BY name,id', [b], db)
export async function saveWorkers(b, rows, id) {
  return tx(async (db) => {
    const s = await settings(b, db, true),
      old = await workers(b, db)
    if (id)
      requireThat(
        old.some((w) => w.id === id),
        404,
        'Worker not found.',
      )
    const checked = preview(
      rows,
      old.filter((w) => w.id !== id),
    )
    requireThat(
      checked.every((x) => !x.error),
      422,
      checked.find((x) => x.error)?.error,
    )
    for (const { row: v } of checked) {
      const code = v.code || old.find((w) => w.id === id)?.code || 'W-' + randomUUID().slice(0, 12)
      const values = [
        code,
        v.name,
        v.mobile || null,
        v.email || null,
        v.department,
        v.designation,
        v.joined || null,
        String(cents(v.salary)),
        v.pay_day,
        v.language,
        v.consent,
        v.active,
      ]
      let wid = id
      if (id)
        await query(
          'UPDATE workforce_workers SET code=?,name=?,mobile=?,email=?,department=?,designation=?,joined=?,salary_paise=?,pay_day=?,language=?,consent=?,active=? WHERE business_id=? AND id=?',
          [...values, b, id],
          db,
        )
      else
        wid = (
          await query(
            'INSERT INTO workforce_workers(code,name,mobile,email,department,designation,joined,salary_paise,pay_day,language,consent,active,business_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            [...values, b],
            db,
          )
        ).insertId
      if (!id && s.autopilot && s.welcome && v.active && v.consent)
        await campaign(
          db,
          s,
          {
            ids: [wid],
            title: 'Welcome',
            template: 'welcome',
            body: '',
            channel: s.channel,
            key: 'welcome:' + wid,
          },
          'welcome',
          true,
        )
    }
    await log(db, b, id ? 'Updated worker details.' : 'Added ' + rows.length + ' worker(s).')
    return { count: rows.length }
  })
}
export async function deleteWorker(b, id) {
  return tx(async (db) => {
    const worker = await one(
      'SELECT id, name, code FROM workforce_workers WHERE business_id=? AND id=?',
      [b, id],
      db,
    )
    requireThat(worker, 404, 'Worker not found.')
    await query('DELETE FROM workforce_workers WHERE business_id=? AND id=?', [b, id], db)
    await log(db, b, `Deleted worker ${worker.name} (${worker.code}).`)
    return { deleted: true, id: worker.id, summary: `Deleted worker ${worker.name}.` }
  })
}
export async function campaign(db, s, v, rule = 'explicit', optional = false) {
  const b = s.business_id
  const previous = await one(
    'SELECT id FROM workforce_notifications WHERE business_id=? AND request_key=?',
    [b, v.key],
    db,
  )
  if (previous) return { id: previous.id, duplicate: true }
  const selected = (await workers(b, db)).filter(
    (w) =>
      v.ids.includes(w.id) && w.active && w.consent && (v.channel === 'email' ? w.email : w.mobile),
  )
  if (!selected.length && optional) return { count: 0 }
  requireThat(
    selected.length,
    422,
    'No active, consenting workers with a contact for this channel.',
  )
  if (!optional) {
    if (!capabilities(s)[v.channel]) {
      const msg =
        v.channel === 'whatsapp_web'
          ? 'WhatsApp is not connected. Click Connect WhatsApp and scan the QR code before sending.'
          : v.channel === 'cloud'
            ? s.wa_disconnected
              ? 'WhatsApp Business Platform is disconnected for this workspace.'
              : 'WhatsApp Business Platform is not connected.'
            : 'Gmail is not connected to this workspace. Connect Gmail in Account Settings or choose WhatsApp.'
      requireThat(false, 409, msg)
    }
    requireThat(!s.paused, 409, 'Emergency pause is on.')
  }
  requireThat(
    v.channel !== 'cloud' || !v.body,
    422,
    'Select a standard approved WhatsApp template.',
  )
  const queueLimit = Math.max(1, Number(env.WORKFORCE_QUEUE_LIMIT || (env.NODE_ENV === 'test' ? 50000 : 5000)))
  const queued = await one(
    "SELECT COUNT(*) n FROM workforce_notification_recipients WHERE business_id=? AND state IN ('Queued','Processing','Scheduled')",
    [b],
    db,
  )
  requireThat(
    Number(queued?.n || 0) + selected.length <= queueLimit,
    429,
    'The workspace notification queue is full. Wait for existing work to finish before adding more.',
  )
  let attachmentId = v.attachment_id || null
  if (attachmentId) {
    const att = await getAttachmentForBusiness(b, attachmentId, db)
    requireThat(att, 404, 'Attached file was not found or has expired.')
    assertAttachmentSafeForRecipients(att.name, selected.length)
    await query('UPDATE workforce_attachments SET expires_at=NULL WHERE business_id=? AND id=?', [b, attachmentId], db)
  }
  const at=v.scheduled?scheduledUtc(v.scheduled,s.timezone):null
  const initialPaused = v.channel === 'whatsapp_web' && !v.scheduled && !capabilities(s).whatsapp_web
  const result = await query(
    'INSERT INTO workforce_notifications(business_id,request_key,title,template,body,channel,rule_name,attachment_id,run_at) VALUES(?,?,?,?,?,?,?,?,COALESCE(?,UTC_TIMESTAMP()))',
    [b, v.key, v.title, v.template, v.body, v.channel, rule, attachmentId, at],
    db,
  )
  for (const w of selected) {
    await query(
      "INSERT INTO workforce_notification_recipients(business_id,notification_id,worker_id,destination,body,language,state,detail,next_at) VALUES(?,?,?,?,?,?,?,?,COALESCE(?,UTC_TIMESTAMP()))",
      [
        b,
        result.insertId,
        w.id,
        v.channel === 'email' ? w.email : w.mobile,
        render(v.template, v.body, w, s.company),
        w.language,
        v.scheduled ? 'Scheduled' : initialPaused ? 'Paused' : 'Queued',
        initialPaused ? 'Paused: WhatsApp Web session is disconnected.' : '',
        at,
      ],
      db,
    )
  }
  await log(db, b, v.title + ' · ' + selected.length + (v.scheduled?' recipient(s) scheduled.':' recipient(s) queued.'))
  return { id: result.insertId, count: selected.length, excluded: v.ids.length - selected.length }
}
export async function payroll(db, s) {
  const day = localMinute(s.timezone).slice(0, 10),
    period = day.slice(0, 7)
  const missing = await query(
    'SELECT id FROM workforce_workers w WHERE business_id=? AND active=1 AND salary_paise>0 AND (joined IS NULL OR joined<=?) AND NOT EXISTS(SELECT 1 FROM workforce_payroll p WHERE p.worker_id=w.id AND p.period=?)',
    [s.business_id, day, period],
    db,
  )
  const r = await query(
    'INSERT IGNORE INTO workforce_payroll(business_id,worker_id,period,amount,due) SELECT business_id,id,?,salary_paise,DATE_ADD(?, INTERVAL (LEAST(pay_day,DAY(LAST_DAY(?)))-1) DAY) FROM workforce_workers WHERE business_id=? AND active=1 AND salary_paise>0 AND (joined IS NULL OR joined<=?)',
    [period, period + '-01', day, s.business_id, day],
    db,
  )
  if (s.autopilot && s.salary_notice && r.affectedRows)
    await campaign(
      db,
      s,
      {
        ids: missing.map((w) => w.id),
        title: 'Salary update',
        template: 'salary',
        body: '',
        channel: s.channel,
        key: 'payroll:' + period + ':' + missing[0].id,
      },
      'salary_notice',
      true,
    )
  if (r.affectedRows)
    await log(
      db,
      s.business_id,
      'Generated ' + r.affectedRows + ' salary records for ' + period + '.',
    )
  return { count: r.affectedRows, period }
}
export async function pay(b, id, input) {
  const v = z
    .object({
      amount: money,
      reference: z.string().trim().min(3).max(128),
      date: z.iso.date(),
      verified: z.literal(true),
      notify: z.boolean().optional(),
    })
    .parse(input)
  return tx(async (db) => {
    const s = await settings(b, db, true)
    const p = await one(
      'SELECT * FROM workforce_payroll WHERE business_id=? AND id=? FOR UPDATE',
      [b, id],
      db,
    )
    requireThat(p, 404, 'Salary record not found.')
    const amount = cents(v.amount)
    requireThat(
      amount > 0n && amount <= BigInt(p.amount) - BigInt(p.paid),
      422,
      'Enter a positive amount within the unpaid balance.',
    )
    requireThat(
      v.date <= localMinute(s.timezone).slice(0, 10),
      422,
      'Verification date cannot be in the future.',
    )
    const r = await query(
      'INSERT INTO workforce_salary_payments(business_id,payroll_id,amount,reference,received) VALUES(?,?,?,?,?)',
      [b, id, String(amount), v.reference, v.date],
      db,
    )
    await query(
      'UPDATE workforce_payroll SET paid=paid+? WHERE business_id=? AND id=?',
      [String(amount), b, id],
      db,
    )
    if (v.notify ?? (s.autopilot && s.salary_notice))
      await campaign(
        db,
        s,
        {
          ids: [p.worker_id],
          title: 'Salary payment confirmation',
          template: 'confirmation',
          body: '',
          channel: s.channel,
          key: 'payment:' + r.insertId,
        },
        s.autopilot && s.salary_notice ? 'salary_notice' : 'explicit',
        true,
      )
    await log(db, b, 'Verified salary receipt for ' + p.period + '.')
    return { id: r.insertId }
  })
}
export async function tickRules(b) {
  await tx(async (db) => {
    const s = await settings(b, db, true)
    if (!s.autopilot || s.paused) return
    await payroll(db, s)
    const now = localMinute(s.timezone),
      date = now.slice(0, 10)
    if (s.owner_notice && capabilities(s).email) {
      const upcoming = await one(
        'SELECT COUNT(*) n FROM workforce_payroll WHERE business_id=? AND amount>paid AND due BETWEEN ? AND DATE_ADD(?,INTERVAL 3 DAY)',
        [b, date, date],
        db,
      )
      if (upcoming.n) {
        const r = await query(
          "INSERT IGNORE INTO workforce_notifications(business_id,request_key,title,template,body,channel,rule_name,run_at) VALUES(?,?,'Upcoming payroll','general','','email','owner_notice',UTC_TIMESTAMP())",
          [b, 'owner:' + date],
          db,
        )
        if (r.affectedRows)
          await query(
            "INSERT INTO workforce_notification_recipients(business_id,notification_id,destination,body,language,state,next_at) VALUES(?,?,?,?,'English','Queued',UTC_TIMESTAMP())",
            [
              b,
              r.insertId,
              s.mailbox,
              upcoming.n +
                ' unpaid salary records are due within three days. Open Workforce → Payments.',
            ],
            db,
          )
      }
    }
    const due = await query(
      "SELECT * FROM workforce_reminders WHERE business_id=? AND active=1 AND next_local<=? AND (spec->>'$.template'<>'meeting' OR ?=1) AND (spec->>'$.template'<>'deadline' OR ?=1) ORDER BY next_local LIMIT 30 FOR UPDATE",
      [b, now, s.meeting, s.deadline],
      db,
    )
    for (const r of due) {
      const v = typeof r.spec === 'string' ? JSON.parse(r.spec) : r.spec
      const rule = ['meeting', 'deadline'].includes(v.template) ? v.template : 'scheduled'
      if (rule !== 'scheduled' && !s[rule]) continue
      const occurrence = await campaign(
        db,
        s,
        { ...v, key: 'reminder:' + r.id + ':' + r.next_local },
        rule,
        true,
      )
      if (occurrence.id)
        await query(
          "UPDATE workforce_notification_recipients SET state='Queued',next_at=UTC_TIMESTAMP() WHERE notification_id=? AND state='Scheduled'",
          [occurrence.id],
          db,
        )
      let next = r.next_local
      if (r.frequency !== 'once') {
        do {
          next = nextDate(next, r.frequency, r.anchor_day)
        } while (next <= now)
        await campaign(
          db,
          s,
          { ...v, key: 'reminder:' + r.id + ':' + next, scheduled: next },
          rule,
          true,
        )
      }
      await query(
        'UPDATE workforce_reminders SET active=?,next_local=? WHERE id=? AND business_id=?',
        [r.frequency !== 'once', next, r.id, b],
        db,
      )
    }
  })
}
async function limitReached(db, b, channel) {
  const usage = await one(
    "SELECT COUNT(*) total,COALESCE(SUM(r.updated_at>=UTC_TIMESTAMP()-INTERVAL 1 MINUTE),0) recent FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id WHERE r.business_id=? AND n.channel=? AND r.state IN ('Submitted','Sent','Delivered','Read','Delivery uncertain') AND r.updated_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY",
    [b, channel],
    db,
  )
  return usage.total >= (channel === 'email' ? 400 : 200) || usage.recent >= 20
}
export async function deliverOne(send = submit, businessId = null) {
  const candidate = await one(
    `SELECT r.id,r.business_id FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id JOIN workforce_settings s ON s.business_id=r.business_id JOIN businesses b ON b.id=r.business_id WHERE r.state='Queued' AND r.next_at<=UTC_TIMESTAMP() AND s.paused=0 AND b.demo=0 AND (n.rule_name='explicit' OR s.autopilot=1) AND (? IS NULL OR r.business_id=?) ORDER BY r.next_at,r.id LIMIT 1`,
    [businessId, businessId],
  )
  if (!candidate) return false
  const b = candidate.business_id,
    id = candidate.id
  const claimed = await query(
    "UPDATE workforce_notification_recipients SET state='Processing' WHERE id=? AND next_at<=UTC_TIMESTAMP() AND state='Queued'",
    [id],
  )
  if (!claimed.affectedRows) return true
  await tx(async (db) => {
    const s = await settings(b, db, true),
      j = await one(
        "SELECT r.*,n.request_key,n.rule_name,n.channel,n.template,n.title,n.attachment_id,n.body custom_body,w.name,w.department,w.active,w.consent,w.mobile,w.email FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id LEFT JOIN workforce_workers w ON w.id=r.worker_id WHERE r.business_id=? AND r.id=? AND r.state='Processing' FOR UPDATE",
        [b, id],
        db,
      )
    if (!j) return
    if (j.attachment_id) {
      j.attachment = await getAttachmentForBusiness(b, j.attachment_id, db)
    }
    let state = 'Cancelled',
      detail = '',
      providerId = null
    const eligible = j.worker_id
      ? j.active && j.consent && j.destination === (j.channel === 'email' ? j.email : j.mobile)
      : j.channel==='whatsapp_web' ? !!await one('SELECT business_id FROM ops_config WHERE business_id=? AND owner_verified=1 AND owner_phone=?',[b,j.destination],db) : ['explicit','scheduled','owner_notice'].includes(j.rule_name) && j.destination===s.mailbox
    const taskReminder=/^task-reminder:(\d+):/.exec(j.request_key)
    const stillDue=!taskReminder||await one("SELECT id FROM ops_tasks WHERE business_id=? AND id=? AND worker_id=? AND remind=1 AND state NOT IN ('Completed','Submitted','Cancelled')",[b,taskReminder[1],j.worker_id],db)
    if(!stillDue)detail='Task is no longer awaiting work.'
    else if (!eligible) detail = 'Worker eligibility or contact changed.'
    else if (s.paused || (j.rule_name !== 'explicit' && !s.autopilot)) state = 'Queued'
    else if (Object.hasOwn(s, j.rule_name) && !s[j.rule_name]) detail = 'Automation rule disabled.'
    else if (j.channel === 'cloud' && render(j.template, '', j, s.company) !== j.body)
      detail = 'Personalization changed. Review and send a new campaign.'
    else if (j.channel === 'manual') state = 'Manual send required'
    else if (j.attachment_id && !j.attachment) {
      state = 'Failed'
      detail = 'Required attachment is no longer available.'
    } else if (!capabilities(s)[j.channel]) {
      if (j.channel === 'whatsapp_web') {
        state = 'Paused'
        detail = 'Paused: WhatsApp session is disconnected. Connect WhatsApp to resume.'
      } else {
        state = 'Failed'
        detail =
          j.channel === 'cloud'
            ? s.wa_disconnected
              ? 'WhatsApp Business Platform disconnected before sending.'
              : 'WhatsApp Business Platform credentials missing or invalid.'
            : 'Provider disconnected.'
      }
    } else if (await limitReached(db, b, j.channel)) {
      state = 'Queued'
      detail = 'Waiting for channel sending capacity.'
    } else
      try {
        j.attempts++
        providerId = await send(s, j)
        state = 'Submitted'
      } catch (e) {
        const code = Number(e.responseCode)
        const rawDetail = String(e.providerDetail || e.message || '').trim()
        if (code >= 400 && code < 500 && code !== 404 && j.attempts < 3) {
          state = 'Queued'
          detail = rawDetail
            ? ('Temporary rejection: ' + rawDetail).slice(0, 480)
            : 'Temporary rejection. Retry scheduled.'
        } else if (code >= 400 || e.code === 'EAUTH') {
          state = 'Failed'
          detail = rawDetail ? rawDetail.slice(0, 480) : 'Provider rejected submission.'
        } else {
          state = 'Delivery uncertain'
          detail = (
            (rawDetail ? rawDetail.slice(0, 320) + ' — ' : '') +
            'Check provider records before contacting this worker again.'
          ).slice(0, 480)
        }
      }
    await query(
      "UPDATE workforce_notification_recipients SET state=?,detail=?,provider_id=?,attempts=?,submitted_at=IF(?='Submitted',UTC_TIMESTAMP(),submitted_at),next_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 MINUTE) WHERE business_id=? AND id=?",
      [state, detail, providerId, j.attempts, state, b, id],
      db,
    )
  })
  return true
}

export async function reconcilePausedWhatsAppJobs(b) {
  const s = await settings(b)
  await query(
    `UPDATE workforce_notification_recipients r
     JOIN workforce_notifications n ON n.id=r.notification_id
     SET r.state='Cancelled', r.detail='Cancelled: scheduled reminder expired while WhatsApp was disconnected.'
     WHERE r.business_id=? AND n.channel='whatsapp_web' AND n.rule_name<>'explicit'
       AND r.state='Paused' AND n.run_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 MINUTE)`,
    [b],
  ).catch(() => {})
  if (!s.paused && capabilities(s).whatsapp_web) {
    await query(
      `UPDATE workforce_notification_recipients r
       JOIN workforce_notifications n ON n.id=r.notification_id
       SET r.state='Queued', r.detail='Resumed after WhatsApp connected.', r.next_at=UTC_TIMESTAMP()
       WHERE r.business_id=? AND n.channel='whatsapp_web' AND r.state='Paused'
         AND (n.rule_name='explicit' OR n.run_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 MINUTE))`,
      [b],
    ).catch(() => {})
  }
}

export async function retryFailedRecipient(b, recipientId) {
  return tx(async (db) => {
    const s = await settings(b, db, true)
    const j = await one(
      "SELECT r.*,n.channel,n.title,n.body custom_body,w.active,w.consent,w.mobile,w.email FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id LEFT JOIN workforce_workers w ON w.id=r.worker_id WHERE r.business_id=? AND r.id=? FOR UPDATE",
      [b, recipientId],
      db,
    )
    requireThat(j, 404, 'Notification delivery record not found.')
    requireThat(
      j.state === 'Failed' || j.state === 'Paused',
      409,
      j.state === 'Delivery uncertain'
        ? 'Delivery uncertain cannot be automatically retried; verify provider logs first.'
        : `Only Failed or Paused deliveries can be re-queued (current state: ${j.state}).`,
    )
    requireThat(!s.paused, 409, 'Emergency pause is on.')
    requireThat(capabilities(s)[j.channel], 409, 'Selected provider is disconnected or not configured.')
    if (j.worker_id) {
      const currentDest = j.channel === 'email' ? j.email : j.mobile
      requireThat(j.active && j.consent && currentDest === j.destination, 409, 'Worker is inactive, unconsented, or contact changed.')
    }
    await query(
      "UPDATE workforce_notification_recipients SET state='Queued',detail='Retry requested by owner.',attempts=0,provider_id=NULL,next_at=UTC_TIMESTAMP() WHERE business_id=? AND id=?",
      [b, recipientId],
      db,
    )
    await log(db, b, `Queued manual retry for failed notification (${j.title}).`)
    return { id: recipientId, state: 'Queued' }
  })
}
