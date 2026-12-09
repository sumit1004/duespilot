import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import multer from 'multer'
import { extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { env, tx, query, one, requireThat, activity, fail, exclusive } from './db.js'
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
import {
  MAX_BATCH_BYTES,
  MAX_FILES_PER_BATCH,
  MAX_FILE_BYTES,
  MAX_RECORDS_PER_BATCH,
  detectFileFormat,
  evaluateBatchRecords,
  extractCsvRecords,
  extractExcelRecords,
  extractPdfRecords,
  sanitizeFilename,
  summarizeBatch,
  validateSingleRecord,
} from './ingest.js'
import { runAgent, processAiRetryQueue } from './agent.js'
import { approve, sendConnectionTest, syncInbox, testMailbox, sendManualEmail, dispatchAutomaticApproval } from './mail.js'
import { mode, emailConnectionState } from './transport.js'
import { selectResponseChannel } from './whatsappRecovery.js'
import { getSessionStatus } from './workforce/whatsappWeb.js'
import {
  getAiSettingsView,
  testAiConnection,
  refreshModelAvailability,
  resolveModelsForWorkspace,
} from './ai.js'
import { getEffectiveRecoveryMode } from './policy.js'
import {
  assertWorkspaceAuthorized,
  cancelPaymentLink,
  getOrCreatePaymentLink,
  getPaymentSettingsView,
  listInvoicePaymentLinks,
  reconcilePendingPayments,
  resolveDefaultInvoiceIsTest,
  retireStaleCreatedLinks,
  syncInvoicePayments,
  testConnection,
  updatePaymentSettings,
} from './razorpay.js'

const file = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 16, parts: 18, headerPairs: 200 },
}).single('file')
const batchFiles = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_FILES_PER_BATCH,
    fields: 8,
    parts: MAX_FILES_PER_BATCH + 8,
    headerPairs: 200,
  },
}).fields([
  { name: 'files', maxCount: MAX_FILES_PER_BATCH },
  { name: 'file', maxCount: MAX_FILES_PER_BATCH },
])
const uploadRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many upload requests. Please wait before trying again.' },
})
const uploadBodyLimit = (limit) => (req, res, next) => {
  const length = Number(req.headers['content-length'])
  if (Number.isFinite(length) && length > limit + 256 * 1024) {
    return res.status(413).json({ error: `Upload request exceeds the ${Math.round(limit / (1024 * 1024))} MB limit.` })
  }
  next()
}
function createDocumentLimiter(concurrency, maxQueue) {
  let active = 0
  const pending = []
  const drain = () => {
    while (active < concurrency && pending.length) {
      const item = pending.shift()
      active += 1
      Promise.resolve().then(item.task).then(item.resolve, item.reject).finally(() => {
        active -= 1
        drain()
      })
    }
  }
  return (task) => new Promise((resolve, reject) => {
    if (pending.length >= maxQueue) {
      reject(Object.assign(new Error('Document processing queue is full. Retry shortly.'), { status: 429, expose: true }))
      return
    }
    pending.push({ task, resolve, reject })
    drain()
  })
}
const documentLimiter = createDocumentLimiter(
  Math.max(1, Number(env.DOCUMENT_PROCESS_CONCURRENCY || 2)),
  Math.max(1, Number(env.DOCUMENT_PROCESS_QUEUE || 24)),
)
const api = Router()
// Keep quarantined invoices inaccessible even to direct document and mutation URLs.
api.param('id', async (req, res, next, id) => {
  if (/^\/(invoices|inbox)\//.test(req.path) && /^\d+$/.test(id)) await invoice(req.b, id)
  next()
})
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
    `SELECT a.id,a.invoice_id,i.number,i.buyer,'Approval' kind,a.reason detail,a.created_at FROM approvals a JOIN live_invoice_balances i ON i.id=a.invoice_id WHERE a.business_id=? AND a.state='Pending'
 UNION ALL SELECT t.id,t.invoice_id,i.number,i.buyer,t.kind,t.detail,t.created_at FROM followup_tasks t JOIN live_invoice_balances i ON i.id=t.invoice_id WHERE t.business_id=? AND t.state='Pending' AND t.kind NOT IN ('Reminder','Commitment') AND i.archived=0
 ORDER BY created_at DESC`,
    [b, b],
  )
const activityList = (b) =>
  query(
    'SELECT a.id,a.invoice_id,a.tool,a.summary,a.created_at,i.number FROM agent_actions a JOIN live_invoice_balances i ON i.id=a.invoice_id WHERE a.business_id=? ORDER BY a.id DESC LIMIT 40',
    [b],
  )
async function settingsView(b) {
  const s = await settings(b)
  if (s.demo) {
    return {
      business_id: b,
      name: s.name,
      demo: true,
      active: true,
      language: s.language,
      tone: s.tone,
      recovery_mode: 'manual',
      autopilot_paused: true,
      transport: 'Demo Mode',
      mailbox: null,
      interval_days: s.interval_days,
      max_reminders: s.max_reminders,
      last_submission: null,
      ai: false,
      model: null,
      aiEngine: { provider: 'demo', connected: false, status: 'Disabled in Demo Mode' },
      sync: null,
      payment: { provider: 'Razorpay', connected: false, status: 'Disabled in Demo Mode', mode: 'demo', keyHint: '' },
      whatsapp: { connected: false, status: 'Disabled in Demo Mode', sessionState: 'Disabled in Demo Mode', qr: null },
    }
  }
  const { primaryModel } = await resolveModelsForWorkspace(b)
  const email = emailConnectionState(s)
  return {
    business_id: b,
    name: s.name,
    demo: !!s.demo,
    active: !!s.active,
    language: s.language,
    tone: s.tone,
    recovery_mode: s.recovery_mode === 'automatic' ? 'automatic' : 'manual',
    autopilot_paused: Boolean(s.autopilot_paused),
    transport: mode(s),
    mailbox: email.status === 'connected' ? s.mailbox : null,
    email,
    interval_days: s.interval_days,
    max_reminders: s.max_reminders,
    last_submission: (
      await one(
        "SELECT MAX(created_at) at FROM emails WHERE business_id=? AND transport='Gmail' AND direction='Outgoing'",
        [b],
      )
    ).at,
    ai: !!env.GEMINI_API_KEY,
    model: primaryModel,
    aiEngine: await getAiSettingsView(b),
    sync:
      (await one('SELECT last_success,error FROM email_sync_state WHERE business_id=?', [b])) ||
      null,
    payment: await getPaymentSettingsView(b),
    whatsapp: await getSessionStatus(b),
  }
}
api.get('/dashboard/summary', async (req, res) => {
  const b = req.b
  const totals = await one(
    `SELECT COALESCE(SUM(IF(archived=0,outstanding,0)),0) outstanding,
     COALESCE(SUM(IF(archived=0 AND due<?,outstanding,0)),0) overdue,
     COALESCE(SUM(net_recovered),0) recovered,
     COALESCE(SUM(razorpay_recovered),0) razorpay_recovered,
     COALESCE(SUM(manual_recovered),0) manual_recovered,
     COALESCE(SUM(refunded),0) refunded,
     COALESCE(SUM(test_recovered),0) test_recovered,
     COALESCE(SUM(IF(archived=0 AND is_test=1,outstanding,0)),0) test_outstanding,
     COALESCE(SUM(CASE WHEN archived=0 AND outstanding=0 THEN 1 ELSE 0 END),0) paid_count,
     COALESCE(SUM(CASE WHEN archived=0 AND outstanding>0 AND outstanding<total THEN 1 ELSE 0 END),0) partial_count,
     COALESCE(SUM(CASE WHEN archived=0 AND outstanding=total THEN 1 ELSE 0 END),0) unpaid_count
     FROM live_invoice_balances WHERE business_id=?`,
    [today(), b],
  )
  const linkCounts = await one(
    `SELECT
     (SELECT COUNT(*) FROM payment_links WHERE business_id=? AND status IN ('created','partially_paid') AND (expires_at IS NULL OR expires_at>UTC_TIMESTAMP())) pending_links_count,
     (SELECT COUNT(*) FROM payment_reconciliations WHERE business_id=? AND status='NeedsReview') reconciliation_issues_count`,
    [b, b],
  )
  const commitments = await query(
    "SELECT c.*,i.number,i.buyer FROM payment_commitments c JOIN live_invoice_balances i ON i.id=c.invoice_id WHERE c.business_id=? AND c.state='Promised' AND i.archived=0 ORDER BY promised_on",
    [b],
  )
  const last = await one(
    "SELECT summary,created_at FROM agent_runs WHERE invoice_id IN (SELECT id FROM live_invoice_balances) AND business_id=? AND state='Completed' ORDER BY id DESC LIMIT 1",
    [b],
  )
  const latest = await one(
    'SELECT state,summary FROM agent_runs WHERE invoice_id IN (SELECT id FROM live_invoice_balances) AND business_id=? ORDER BY id DESC LIMIT 1',
    [b],
  )
  res.json({
    totals: {
      ...totals,
      pending_links_count: Number(linkCounts?.pending_links_count || 0),
      reconciliation_issues_count: Number(linkCounts?.reconciliation_issues_count || 0),
    },
    actions: await attention(b),
    pendingApprovals: await query(
      `SELECT a.id,a.invoice_id,a.kind,a.address,a.subject,a.body,a.reason,a.transport,a.policy_decision,a.policy_reason,a.version,a.created_at,i.number,i.buyer,i.outstanding,i.is_test
       FROM approvals a JOIN live_invoice_balances i ON i.id=a.invoice_id
       WHERE a.business_id=? AND a.state='Pending' ORDER BY a.id DESC LIMIT 40`,
      [b],
    ),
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
      recovery_mode: z.enum(['manual', 'automatic']).optional(),
      autopilot_paused: z.boolean().optional(),
    })
    .parse(req.body)
  await tx(async (db) => {
    const prev = await settings(req.b, db)
    const nextMode = v.recovery_mode ?? (prev?.recovery_mode === 'automatic' ? 'automatic' : 'manual')
    const nextPaused = v.autopilot_paused === undefined ? Number(prev?.autopilot_paused || 0) : v.autopilot_paused ? 1 : 0
    await query('UPDATE businesses SET name=? WHERE id=?', [v.name, req.b], db)
    await query(
      'UPDATE business_settings SET active=?,interval_days=?,max_reminders=?,tone=?,language=?,recovery_mode=?,autopilot_paused=? WHERE business_id=?',
      [v.active, v.interval_days, v.max_reminders, v.tone, v.language, nextMode, nextPaused, req.b],
      db,
    )
  })
  res.json(await settingsView(req.b))
})
api.post('/settings/autopilot', async (req, res) => {
  const v = z
    .object({
      recovery_mode: z.enum(['manual', 'automatic']).optional(),
      autopilot_paused: z.boolean().optional(),
    })
    .parse(req.body || {})
  await tx(async (db) => {
    const prev = await settings(req.b, db)
    const nextMode = v.recovery_mode ?? (prev?.recovery_mode === 'automatic' ? 'automatic' : 'manual')
    const nextPaused = v.autopilot_paused === undefined ? Number(prev?.autopilot_paused || 0) : v.autopilot_paused ? 1 : 0
    await query(
      'UPDATE business_settings SET recovery_mode=?,autopilot_paused=? WHERE business_id=?',
      [nextMode, nextPaused, req.b],
      db,
    )
  })
  res.json(await settingsView(req.b))
})
api.get('/settings/ai', async (req, res) => res.json(await getAiSettingsView(req.b)))
api.post('/settings/ai/test', async (req, res) => res.json(await testAiConnection(req.b)))
api.post('/settings/ai/refresh-models', async (req, res) => {
  const models = await refreshModelAvailability(req.b)
  res.json({ ok: true, models, aiEngine: await getAiSettingsView(req.b) })
})
api.post('/settings/ai/retry-jobs', async (req, res) => {
  await query(
    "UPDATE business_settings SET ai_needs_attention=0,ai_circuit_open_until=NULL WHERE business_id=?",
    [req.b],
  )
  await query(
    "UPDATE ai_jobs SET status='Queued',next_retry_at=UTC_TIMESTAMP() WHERE business_id=? AND status IN ('Retry scheduled','Failed','Owner review required')",
    [req.b],
  )
  const resQueue = await processAiRetryQueue(req.b)
  res.json({ ok: true, ...resQueue, aiEngine: await getAiSettingsView(req.b) })
})
api.post('/settings/send-test', async (req, res) => {
  const v = z
    .object({
      address: z.email().transform((v) => v.toLowerCase()),
      key: z.uuid(),
      confirmed: z.literal(true),
    })
    .parse(req.body)
  res.json(await sendConnectionTest(req.b, v.address, v.key))
})
api.post('/settings/test-email', async (req, res) =>
  res.json(await testMailbox(await settings(req.b))),
)
api.get('/settings/payments', async (req, res) => {
  const s = await settings(req.b)
  if (s.demo)
    return res.json({ provider: 'Razorpay', connected: false, status: 'Disabled in Demo Mode', mode: 'demo', keyHint: '' })
  return res.json(await getPaymentSettingsView(req.b))
})
api.patch('/settings/payments', async (req, res) => {
  const v = z
    .object({
      allowPartialPayments: z.boolean().optional(),
      linkExpiryDays: z.number().int().min(1).max(90).optional(),
      autoAttachPaymentLink: z.boolean().optional(),
      autoAcknowledgePayment: z.boolean().optional(),
      defaultInvoiceEnvironment: z.enum(['live', 'test']).optional(),
    })
    .parse(req.body || {})
  res.json(await updatePaymentSettings(req.b, v))
})
api.post('/settings/payments/test-connection', async (req, res) =>
  res.json(await testConnection(req.b)),
)
api.post('/settings/payments/sync', async (req, res) => {
  await assertWorkspaceAuthorized(req.b)
  await reconcilePendingPayments(req.b)
  res.json({ ok: true, settings: await getPaymentSettingsView(req.b) })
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
  if (req.body.intent === 'Clarification') {
    const context = await invoice(req.b, id)
    requireThat(
      context.disputed || context.clarify,
      409,
      'Open dispute or clarification review required.',
    )
    return res.json(await runAgent(req.b, id, 'Clarification'))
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
api.post('/invoices/extract', uploadRateLimit, uploadBodyLimit(MAX_FILE_BYTES), file, async (req, res) => {
  const f = upload(req.file, true)
  const result = await extractPDF(f.bytes)
  const doc = await query(
    "INSERT INTO documents(business_id,name,kind,mime,bytes) VALUES(?,?,'Original',?,?)",
    [req.b, f.name, f.mime, f.bytes],
  )
  res.json({ ...result, document_id: doc.insertId })
})
async function processSingleUploadedFile(businessId, fileObj, batchId) {
  const fileId = fileObj.id || randomUUID()
  const safeName = sanitizeFilename(fileObj.originalname || fileObj.name)
  const fallbackExt = extname(safeName).replace(/^\./, '').toUpperCase() || 'FILE'

  let format = fallbackExt
  try {
    format = detectFileFormat(fileObj.buffer, safeName)
  } catch (e) {
    return {
      file: {
        id: fileId,
        name: safeName,
        format: ['PDF', 'CSV', 'XLSX', 'XLS'].includes(fallbackExt) ? fallbackExt : 'UNKNOWN',
        size_bytes: fileObj.size ?? fileObj.buffer?.length ?? 0,
        status: 'Failed',
        extracted_count: 0,
        warnings: [],
        skipped_sheets: [],
        error: e.message,
        retryable: false,
      },
      records: [],
    }
  }

  let docId = fileObj.document_id || null
  try {
    let extracted
    if (format === 'PDF') {
      if (!docId) {
        const doc = await query(
          "INSERT INTO documents(business_id,name,kind,mime,bytes) VALUES(?,?,'Original','application/pdf',?)",
          [businessId, safeName, fileObj.buffer],
        )
        docId = doc.insertId
      }
      extracted = await extractPdfRecords(fileObj.buffer, safeName, fileId, docId)
    } else if (format === 'CSV') {
      extracted = await extractCsvRecords(fileObj.buffer, safeName, fileId)
    } else {
      extracted = await extractExcelRecords(fileObj.buffer, safeName, fileId, format)
    }

    if (docId) {
      await query(
        'INSERT INTO upload_batch_files(id,batch_id,business_id,name,format,size_bytes,status,document_id,raw_bytes,error) VALUES(?,?,?,?,?,?,?,?,NULL,NULL) ON DUPLICATE KEY UPDATE status=VALUES(status),raw_bytes=NULL,error=NULL',
        [
          fileId,
          batchId,
          businessId,
          safeName,
          format,
          fileObj.size ?? fileObj.buffer.length,
          'Extracted',
          docId,
        ],
      )
    }

    return {
      file: {
        id: fileId,
        name: safeName,
        format,
        size_bytes: fileObj.size ?? fileObj.buffer.length,
        status: 'Extracted',
        extracted_count: extracted.records.length,
        warnings: extracted.warnings || [],
        skipped_sheets: extracted.skippedSheets || [],
        mapping: extracted.mapping || null,
        document_id: docId,
        error: '',
        retryable: false,
      },
      records: extracted.records,
    }
  } catch (e) {
    const retryable = Boolean(e?.retryable)
    if (retryable || docId) {
      await query(
        'INSERT INTO upload_batch_files(id,batch_id,business_id,name,format,size_bytes,status,document_id,raw_bytes,error) VALUES(?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status),raw_bytes=VALUES(raw_bytes),error=VALUES(error)',
        [
          fileId,
          batchId,
          businessId,
          safeName,
          format,
          fileObj.size ?? fileObj.buffer.length,
          'Failed',
          docId,
          retryable ? fileObj.buffer : null,
          String(e.message || 'Extraction failed.').slice(0, 500),
        ],
      )
    }
    return {
      file: {
        id: fileId,
        name: safeName,
        format,
        size_bytes: fileObj.size ?? fileObj.buffer.length,
        status: 'Failed',
        extracted_count: 0,
        warnings: [],
        skipped_sheets: [],
        document_id: docId,
        error: e.message || 'Could not process this file.',
        retryable,
      },
      records: [],
    }
  }
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const idx = next++
        results[idx] = await worker(items[idx], idx)
      }
    }),
  )
  return results
}

function finalizeBatchView(batchId, files, rawRecords, workspaceInvoices, importedRecordIds = []) {
  const importedSet = new Set(importedRecordIds)
  const records = evaluateBatchRecords(rawRecords, workspaceInvoices).map((r) => ({
    ...r,
    imported: importedSet.has(r.record_id),
  }))

  const finalizedFiles = files.map((f) => {
    if (f.status === 'Failed') return f
    const fileRecords = records.filter((r) => r.file_id === f.id)
    const needsReview = fileRecords.some((r) => r.status !== 'Ready')
    return {
      ...f,
      extracted_count: fileRecords.length,
      status: needsReview ? 'Needs review' : 'Extracted',
    }
  })

  const summary = summarizeBatch(finalizedFiles, records)
  return {
    batch_id: batchId,
    files: finalizedFiles,
    records,
    summary,
    existing_numbers: workspaceInvoices.map((i) => String(i.number || '').toLowerCase()),
    can_import: records.some((r) => r.status === 'Ready' && !r.imported),
  }
}

api.post('/invoices/upload/preview', uploadRateLimit, uploadBodyLimit(MAX_BATCH_BYTES), batchFiles, async (req, res) => {
  await query('DELETE FROM upload_batches WHERE expires_at < UTC_TIMESTAMP()')
  const incoming = [...(req.files?.files || []), ...(req.files?.file || [])]
  requireThat(incoming.length > 0, 400, 'Select at least one invoice file to upload.')

  const batchIdInput = typeof req.body?.batch_id === 'string' ? req.body.batch_id.trim() : ''
  let batchId = randomUUID()
  let existingFiles = []
  let existingRecords = []
  let importedRecordIds = []
  let confirmKeys = []

  if (batchIdInput) {
    const existingBatch = await one(
      'SELECT * FROM upload_batches WHERE id=? AND business_id=? AND expires_at > UTC_TIMESTAMP()',
      [batchIdInput, req.b],
    )
    requireThat(existingBatch, 404, 'Upload batch not found or expired.')
    batchId = existingBatch.id
    const parsed = JSON.parse(existingBatch.payload)
    existingFiles = parsed.files || []
    existingRecords = parsed.records || []
    importedRecordIds = parsed.importedRecordIds || []
    confirmKeys = parsed.confirmKeys || []
  } else {
    await query(
      'INSERT INTO upload_batches(id,business_id,payload,expires_at) VALUES(?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 HOUR))',
      [
        batchId,
        req.b,
        JSON.stringify({ files: [], records: [], importedRecordIds: [], confirmKeys: [] }),
      ],
    )
  }

  requireThat(
    existingFiles.length + incoming.length <= MAX_FILES_PER_BATCH,
    413,
    `Select at most ${MAX_FILES_PER_BATCH} files per batch.`,
  )
  const totalBytes =
    existingFiles.reduce((sum, f) => sum + (f.size_bytes || 0), 0) +
    incoming.reduce((sum, f) => sum + (f.size || f.buffer?.length || 0), 0)
  requireThat(totalBytes <= MAX_BATCH_BYTES, 413, 'Total batch size exceeds the 50 MB limit.')

  const processed = await runWithConcurrency(incoming, 2, (fileObj) =>
    documentLimiter(() => processSingleUploadedFile(req.b, fileObj, batchId)),
  )

  const combinedFiles = [...existingFiles, ...processed.map((p) => p.file)]
  const combinedRawRecords = [...existingRecords, ...processed.flatMap((p) => p.records)]
  requireThat(
    combinedRawRecords.length <= MAX_RECORDS_PER_BATCH,
    422,
    `Extracted batch exceeds the limit of ${MAX_RECORDS_PER_BATCH} invoice records.`,
  )

  const workspaceInvoices = await query(
    'SELECT id,number,buyer,email,total FROM live_invoice_balances WHERE business_id=?',
    [req.b],
  )
  const view = finalizeBatchView(
    batchId,
    combinedFiles,
    combinedRawRecords,
    workspaceInvoices,
    importedRecordIds,
  )

  await query(
    'UPDATE upload_batches SET payload=?,expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 HOUR) WHERE id=? AND business_id=?',
    [
      JSON.stringify({
        files: view.files,
        records: view.records,
        importedRecordIds,
        confirmKeys,
      }),
      batchId,
      req.b,
    ],
  )

  res.json({
    ...view,
    default_invoice_environment: (await resolveDefaultInvoiceIsTest(req.b)) ? 'test' : 'live',
  })
})

api.get('/invoices/upload/batches/:batchId', async (req, res) => {
  const batch = await one(
    'SELECT * FROM upload_batches WHERE id=? AND business_id=? AND expires_at > UTC_TIMESTAMP()',
    [req.params.batchId, req.b],
  )
  requireThat(batch, 404, 'Upload batch not found.')
  const parsed = JSON.parse(batch.payload)
  const workspaceInvoices = await query(
    'SELECT id,number,buyer,email,total FROM live_invoice_balances WHERE business_id=?',
    [req.b],
  )
  res.json(
    finalizeBatchView(
      batch.id,
      parsed.files || [],
      parsed.records || [],
      workspaceInvoices,
      parsed.importedRecordIds || [],
    ),
  )
})

api.post('/invoices/upload/batches/:batchId/files/:fileId/retry', async (req, res) => {
  const batch = await one(
    'SELECT * FROM upload_batches WHERE id=? AND business_id=? AND expires_at > UTC_TIMESTAMP()',
    [req.params.batchId, req.b],
  )
  requireThat(batch, 404, 'Upload batch not found.')
  const storedFile = await one(
    'SELECT * FROM upload_batch_files WHERE id=? AND batch_id=? AND business_id=?',
    [req.params.fileId, batch.id, req.b],
  )
  requireThat(storedFile && storedFile.raw_bytes, 409, 'This file cannot be retried.')

  const parsed = JSON.parse(batch.payload)
  const retried = await processSingleUploadedFile(
    req.b,
    {
      id: storedFile.id,
      originalname: storedFile.name,
      size: storedFile.size_bytes,
      buffer: storedFile.raw_bytes,
      document_id: storedFile.document_id,
    },
    batch.id,
  )

  const nextFiles = (parsed.files || []).map((f) => (f.id === storedFile.id ? retried.file : f))
  const nextRecords = [
    ...(parsed.records || []).filter((r) => r.file_id !== storedFile.id),
    ...retried.records,
  ]
  const workspaceInvoices = await query(
    'SELECT id,number,buyer,email,total FROM live_invoice_balances WHERE business_id=?',
    [req.b],
  )
  const view = finalizeBatchView(
    batch.id,
    nextFiles,
    nextRecords,
    workspaceInvoices,
    parsed.importedRecordIds || [],
  )
  await query('UPDATE upload_batches SET payload=? WHERE id=? AND business_id=?', [
    JSON.stringify({
      files: view.files,
      records: view.records,
      importedRecordIds: parsed.importedRecordIds || [],
      confirmKeys: parsed.confirmKeys || [],
    }),
    batch.id,
    req.b,
  ])
  res.json({
    ...view,
    default_invoice_environment: (await resolveDefaultInvoiceIsTest(req.b)) ? 'test' : 'live',
  })
})

api.delete('/invoices/upload/batches/:batchId/files/:fileId', async (req, res) => {
  const batch = await one(
    'SELECT * FROM upload_batches WHERE id=? AND business_id=? AND expires_at > UTC_TIMESTAMP()',
    [req.params.batchId, req.b],
  )
  requireThat(batch, 404, 'Upload batch not found.')
  const parsed = JSON.parse(batch.payload)
  const targetFile = (parsed.files || []).find((f) => f.id === req.params.fileId)
  requireThat(targetFile, 404, 'File not found in batch.')

  await query('DELETE FROM upload_batch_files WHERE id=? AND batch_id=? AND business_id=?', [
    targetFile.id,
    batch.id,
    req.b,
  ])
  if (targetFile.document_id) {
    await query('DELETE FROM documents WHERE id=? AND business_id=? AND invoice_id IS NULL', [
      targetFile.document_id,
      req.b,
    ])
  }

  const nextFiles = (parsed.files || []).filter((f) => f.id !== targetFile.id)
  const nextRecords = (parsed.records || []).filter((r) => r.file_id !== targetFile.id)
  const workspaceInvoices = await query(
    'SELECT id,number,buyer,email,total FROM live_invoice_balances WHERE business_id=?',
    [req.b],
  )
  const view = finalizeBatchView(
    batch.id,
    nextFiles,
    nextRecords,
    workspaceInvoices,
    parsed.importedRecordIds || [],
  )
  await query('UPDATE upload_batches SET payload=? WHERE id=? AND business_id=?', [
    JSON.stringify({
      files: view.files,
      records: view.records,
      importedRecordIds: parsed.importedRecordIds || [],
      confirmKeys: parsed.confirmKeys || [],
    }),
    batch.id,
    req.b,
  ])
  res.json({
    ...view,
    default_invoice_environment: (await resolveDefaultInvoiceIsTest(req.b)) ? 'test' : 'live',
  })
})

api.post('/invoices/upload/confirm', async (req, res) => {
  const confirmSchema = z.object({
    batch_id: z.uuid(),
    request_key: z.string().trim().min(1).max(80).optional(),
    is_test: z.boolean().optional(),
    confirmed: z.literal(true),
    rows: z
      .array(
        z.object({
          record_id: z.string().trim().min(1).max(80),
          number: z.string(),
          buyer: z.string(),
          email: z.string(),
          phone: z.union([z.string(), z.number()]).optional(),
          whatsapp_consent: z.union([z.boolean(), z.number(), z.string()]).optional(),
          preferred_channel: z.string().optional(),
          issued: z.string(),
          due: z.string(),
          total: z.union([z.string(), z.number()]),
          opening_paid: z.union([z.string(), z.number()]),
          currency: z.string().optional(),
          notes: z.string().optional(),
          is_test: z.union([z.boolean(), z.number(), z.string()]).optional(),
          confirmed: z.literal(true),
        }),
      )
      .min(1)
      .max(MAX_RECORDS_PER_BATCH),
  })
  const v = confirmSchema.parse(req.body)

  const outcome = await tx(async (db) => {
    const batch = await one(
      'SELECT * FROM upload_batches WHERE id=? AND business_id=? AND expires_at > UTC_TIMESTAMP() FOR UPDATE',
      [v.batch_id, req.b],
      db,
    )
    requireThat(batch, 404, 'Upload batch not found or expired.')
    const parsed = JSON.parse(batch.payload)
    const batchRecords = parsed.records || []
    const batchRecordMap = new Map(batchRecords.map((r) => [r.record_id, r]))
    const importedRecordIds = new Set(parsed.importedRecordIds || [])
    const confirmKeys = parsed.confirmKeys || []

    if (v.request_key) {
      const prior = confirmKeys.find((k) => k.key === v.request_key)
      if (prior) {
        return {
          ...prior.result,
          imported_count: 0,
          imported_ids: [],
          skipped_duplicates:
            (prior.result.imported_count || 0) + (prior.result.skipped_duplicates || 0),
          already_imported: true,
        }
      }
    }

    const existingRows = await query(
      'SELECT LOWER(number) AS num FROM invoices WHERE business_id=? FOR UPDATE',
      [req.b],
      db,
    )
    const workspaceNumbers = new Set(existingRows.map((r) => r.num))
    const seenSubmitted = new Set()

    const toImport = []
    const skipped = []
    const invalid = []

    for (const row of v.rows) {
      const sourceRec = batchRecordMap.get(row.record_id)
      requireThat(sourceRec, 404, 'One or more invoice records do not belong to this upload batch.')
      if (importedRecordIds.has(row.record_id)) {
        skipped.push({
          record_id: row.record_id,
          number: row.number,
          reason: 'Already imported from this batch.',
        })
        continue
      }

      const explicitRowTest = row.is_test !== undefined
      const checked = validateSingleRecord({
        ...row,
        is_test: Boolean(v.is_test) ? true : row.is_test,
        opening_paid_confirmed: true,
      })
      const errs = Object.values(checked.errors)
      if (errs.length) {
        invalid.push({
          record_id: row.record_id,
          number: checked.number,
          error: errs[0],
        })
        continue
      }

      const key = checked.number.trim().toLowerCase()
      if (workspaceNumbers.has(key)) {
        skipped.push({
          record_id: row.record_id,
          number: checked.number,
          reason:
            'Duplicate invoice: an invoice with this number already exists in your workspace.',
        })
        continue
      }
      if (seenSubmitted.has(key)) {
        skipped.push({
          record_id: row.record_id,
          number: checked.number,
          reason: 'Duplicate invoice number within selected records.',
        })
        continue
      }
      seenSubmitted.add(key)
      toImport.push({
        row: {
          ...checked,
          effectiveIsTest:
            Boolean(v.is_test) || explicitRowTest || sourceRec.is_test ? checked.is_test : undefined,
        },
        sourceRec,
      })
    }

    if (invalid.length) {
      throw fail(422, `Cannot import ${invalid.length} invalid record(s): ${invalid[0].error}`)
    }

    const importedIds = []
    const claimedDocIds = new Set()
    for (const { row, sourceRec } of toImport) {
      let docIdToAttach = sourceRec.document_id || undefined
      if (docIdToAttach) {
        const docRow = await one(
          'SELECT id, invoice_id, name, mime, bytes FROM documents WHERE id=? AND business_id=?',
          [docIdToAttach, req.b],
          db,
        )
        if (!docRow) {
          docIdToAttach = undefined
        } else if (docRow.invoice_id !== null || claimedDocIds.has(docIdToAttach)) {
          const clone = await query(
            "INSERT INTO documents(business_id,name,kind,mime,bytes) VALUES(?,?,'Original',?,?)",
            [req.b, docRow.name, docRow.mime, docRow.bytes],
            db,
          )
          docIdToAttach = clone.insertId
        }
        if (docIdToAttach) claimedDocIds.add(docIdToAttach)
      }

      const createdId = await createInvoice(db, req.b, {
        number: row.number,
        buyer: row.buyer,
        email: row.email,
        phone: row.phone || '',
        whatsapp_consent: Boolean(row.whatsapp_consent),
        preferred_channel: row.preferred_channel || 'gmail',
        issued: row.issued,
        due: row.due,
        total: row.total,
        opening_paid: row.opening_paid,
        notes: row.notes,
        ...(row.effectiveIsTest !== undefined ? { is_test: Boolean(row.effectiveIsTest) } : {}),
        currency: 'INR',
        confirmed: true,
        ...(docIdToAttach ? { document_id: docIdToAttach } : {}),
      })
      importedIds.push(createdId)
      importedRecordIds.add(row.record_id)
      workspaceNumbers.add(row.number.trim().toLowerCase())
    }

    const nextImportedIds = [...importedRecordIds]
    const remainingAttention = batchRecords.filter(
      (r) => !importedRecordIds.has(r.record_id),
    ).length
    const allAlreadyImported = importedIds.length === 0 && skipped.length === v.rows.length
    const result = {
      imported_count: importedIds.length,
      imported_ids: importedIds,
      skipped_duplicates: skipped.length,
      skipped,
      invalid_count: 0,
      remaining_attention_count: remainingAttention,
      already_imported: allAlreadyImported,
    }
    if (v.request_key) {
      confirmKeys.push({ key: v.request_key, result })
    }

    await query(
      'UPDATE upload_batches SET state=?,payload=? WHERE id=? AND business_id=?',
      [
        remainingAttention === 0 ? 'Imported' : 'Ready',
        JSON.stringify({
          files: parsed.files || [],
          records: batchRecords,
          importedRecordIds: nextImportedIds,
          confirmKeys: confirmKeys.slice(-20),
        }),
        batch.id,
        req.b,
      ],
      db,
    )
    return result
  })

  res.status(outcome.already_imported ? 200 : 201).json(outcome)
})

api.post('/invoices/import', uploadRateLimit, uploadBodyLimit(MAX_FILE_BYTES), file, async (req, res) => {
  if (req.file) {
    requireThat(req.file.size <= MAX_FILE_BYTES, 413, 'File exceeds the 10 MB limit.')
    const format = detectFileFormat(req.file.buffer, req.file.originalname)
    const fileId = randomUUID()
    const extracted = await documentLimiter(() =>
      format === 'CSV'
        ? extractCsvRecords(req.file.buffer, req.file.originalname, fileId, { allowAI: false })
        : format === 'XLSX' || format === 'XLS'
          ? extractExcelRecords(req.file.buffer, req.file.originalname, fileId, format, { allowAI: false })
          : extractPdfRecords(req.file.buffer, req.file.originalname, fileId, null),
    )
    const workspaceInvoices = await query(
      'SELECT id,number,buyer,email,total FROM live_invoice_balances WHERE business_id=?',
      [req.b],
    )
    const evaluated = evaluateBatchRecords(extracted.records, workspaceInvoices)
    const preview = evaluated.map((r) => ({
      row: {
        number: r.number,
        buyer: r.buyer,
        email: r.email,
        issued: r.issued,
        due: r.due,
        total: r.total,
        opening_paid: r.opening_paid,
        currency: r.currency,
        notes: r.notes,
        is_test: Boolean(r.is_test),
      },
      index: r.source_row || 2,
      error: r.issues.join(' '),
      status: r.status,
      duplicate: r.duplicate,
    }))
    return res.json({ preview })
  }
  const v = z
    .object({
      confirmed: z.literal(true),
      is_test: z.boolean().optional(),
      rows: z.array(invoiceSchema).min(1).max(500),
    })
    .parse(req.body)
  const ids = await tx(async (db) => {
    const result = []
    for (const row of v.rows) {
      result.push(
        await createInvoice(db, req.b, {
          ...row,
          ...(row.is_test !== undefined || v.is_test !== undefined
            ? { is_test: Boolean(v.is_test) ? true : Boolean(row.is_test) }
            : {}),
        }),
      )
    }
    return result
  })
  res.status(201).json({ ids })
})
api.delete('/invoices', async (req, res) => {
  const result = await tx(async (db) => {
    await query('SELECT id FROM invoices WHERE business_id=? ORDER BY id FOR UPDATE', [req.b], db)
    const rows = await query(
      'SELECT id FROM live_invoice_balances WHERE business_id=?',
      [req.b],
      db,
    )
    if (!rows.length) return { deleted: 0 }
    const blocked = await one(
      "SELECT id FROM approvals a WHERE business_id=? AND state IN ('Sending','Uncertain') AND NOT EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id) LIMIT 1",
      [req.b],
      db,
    )
    requireThat(!blocked, 409, 'Resolve uncertain email submissions before deleting invoices.')
    for (let offset = 0; offset < rows.length; offset += 500) {
      const ids = rows.slice(offset, offset + 500).map((row) => row.id)
      await query(
        `DELETE FROM invoices WHERE business_id=? AND id IN (${ids.map(() => '?').join(',')})`,
        [req.b, ...ids],
        db,
      )
    }
    await query(
      'DELETE FROM buyers WHERE business_id=? AND NOT EXISTS (SELECT 1 FROM invoices WHERE business_id=? AND buyer_id=buyers.id)',
      [req.b, req.b],
      db,
    )
    return { deleted: rows.length }
  })
  res.json(result)
})

api.post('/invoices/bulk-delete', async (req, res) => {
  const v = z
    .object({ ids: z.array(z.coerce.number().int().positive()).min(1).max(500) })
    .parse(req.body)
  const uniqueIds = [...new Set(v.ids)]
  const result = await tx(async (db) => {
    let deleted = 0
    const buyerIds = new Set()
    for (const id of uniqueIds) {
      const inv = await one(
        'SELECT id, buyer_id FROM invoices WHERE business_id=? AND id=? FOR UPDATE',
        [req.b, id],
        db,
      )
      if (!inv) continue
      await editable(db, req.b, id)
      buyerIds.add(inv.buyer_id)
      const r = await query('DELETE FROM invoices WHERE business_id=? AND id=?', [req.b, id], db)
      deleted += r.affectedRows || 0
    }
    for (const buyerId of buyerIds) {
      await query(
        'DELETE FROM buyers WHERE business_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM invoices WHERE business_id=? AND buyer_id=?)',
        [req.b, buyerId, req.b, buyerId],
        db,
      )
    }
    return { deleted }
  })
  res.json(result)
})

api.get('/invoices/:id', async (req, res) => res.json(await details(req.b, req.params.id)))

api.delete('/invoices/:id', async (req, res) => {
  await tx(async (db) => {
    const i = await editable(db, req.b, req.params.id)
    await query('DELETE FROM invoices WHERE business_id=? AND id=?', [req.b, i.id], db)
    await query(
      'DELETE FROM buyers WHERE business_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM invoices WHERE business_id=? AND buyer_id=?)',
      [req.b, i.buyer_id, req.b, i.buyer_id],
      db,
    )
  })
  res.json({ ok: true })
})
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
      'UPDATE invoices SET number=?,issued=?,due=?,total=?,opening_paid=?,notes=?,is_test=? WHERE business_id=? AND id=?',
      [v.number, v.issued, v.due, v.total, v.opening_paid, v.notes, v.is_test ? 1 : 0, req.b, id],
      db,
    )
    await query(
      'UPDATE buyers SET name=?,email=?,phone=?,whatsapp_consent=?,preferred_channel=? WHERE business_id=? AND id=?',
      [
        v.buyer,
        v.email,
        v.phone || null,
        v.whatsapp_consent ? 1 : 0,
        v.preferred_channel,
        req.b,
        i.buyer_id,
      ],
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
api.post('/invoices/:id/environment', async (req, res) => {
  const v = z
    .object({
      is_test: z.boolean(),
      confirmed: z.literal(true),
      reason: z.string().trim().max(240).optional().default(''),
    })
    .parse(req.body || {})
  const id = req.params.id
  const updated = await tx(async (db) => {
    const i = await editable(db, req.b, id)
    requireThat(!i.archived, 409, 'Archived invoices cannot change environment classification.')
    const targetTest = Boolean(v.is_test)
    if (Boolean(i.is_test) === targetTest) return i
    if (targetTest) {
      const livePay = await one(
        "SELECT id FROM payments WHERE business_id=? AND invoice_id=? AND is_test=0 AND COALESCE(provider_mode,'live')<>'test' LIMIT 1",
        [req.b, id],
        db,
      )
      requireThat(
        !livePay,
        409,
        'Cannot reclassify an invoice with verified live payment history as Test Mode. Create a separate Test Mode copy instead.',
      )
      const liveLink = await one(
        "SELECT id FROM payment_links WHERE business_id=? AND invoice_id=? AND provider_mode='live' AND (amount_paid_paise>0 OR status IN ('created','partially_paid','paid')) LIMIT 1",
        [req.b, id],
        db,
      )
      requireThat(
        !liveLink,
        409,
        'Cannot reclassify an invoice with active or paid Live Mode links as Test Mode. Create a separate Test Mode copy instead.',
      )
    } else {
      const testPay = await one(
        "SELECT id FROM payments WHERE business_id=? AND invoice_id=? AND (is_test=1 OR provider_mode='test') LIMIT 1",
        [req.b, id],
        db,
      )
      requireThat(
        !testPay,
        409,
        'Cannot reclassify an invoice with verified Test Mode payment history into a live business invoice.',
      )
      const testLink = await one(
        "SELECT id FROM payment_links WHERE business_id=? AND invoice_id=? AND provider_mode='test' AND (amount_paid_paise>0 OR status IN ('created','partially_paid','paid')) LIMIT 1",
        [req.b, id],
        db,
      )
      requireThat(
        !testLink,
        409,
        'Cannot reclassify an invoice with active or paid Test Mode links into a live business invoice.',
      )
    }
    await query('UPDATE invoices SET is_test=? WHERE business_id=? AND id=?', [
      targetTest ? 1 : 0,
      req.b,
      id,
    ], db)
    await cancelDrafts(db, req.b, id)
    await activity(
      db,
      req.b,
      id,
      'environment_reclassified',
      `Owner reclassified invoice ${i.number} to ${targetTest ? 'Test Mode' : 'Live Business'} environment.${v.reason ? ' ' + v.reason : ''}`,
    )
    return details(req.b, id, db)
  })
  res.json({ ok: true, invoice: updated })
})
api.post('/invoices/:id/test-copy', async (req, res) => {
  z.object({ confirmed: z.literal(true) }).parse(req.body || {})
  const srcId = req.params.id
  const copyId = await tx(async (db) => {
    const src = await invoice(req.b, srcId, db, true)
    requireThat(Number(src.total) > 0, 400, 'Invoice total must be greater than zero.')
    const baseNum = String(src.number || 'INV').replace(/-TEST(-\d+)?$/i, '').slice(0, 50)
    const existingNums = new Set(
      (
        await query('SELECT LOWER(number) AS num FROM invoices WHERE business_id=?', [req.b], db)
      ).map((r) => r.num),
    )
    let candidate = `${baseNum}-TEST`
    let suffix = 2
    while (existingNums.has(candidate.toLowerCase()) && suffix < 100) {
      candidate = `${baseNum}-TEST-${suffix++}`.slice(0, 64)
    }
    const createdId = await createInvoice(db, req.b, {
      number: candidate,
      buyer: src.buyer,
      email: src.email,
      phone: src.buyer_phone || '',
      whatsapp_consent: Boolean(src.whatsapp_consent),
      preferred_channel:
        src.buyer_phone && src.whatsapp_consent ? src.preferred_channel || 'gmail' : 'gmail',
      issued: src.issued,
      due: src.due,
      total: src.total,
      opening_paid: '0.00',
      notes: `${src.notes ? src.notes + '\n' : ''}Test Mode copy of ${src.number}.`.slice(0, 3000),
      is_test: true,
      currency: 'INR',
      confirmed: true,
    })
    await activity(
      db,
      req.b,
      createdId,
      'test_copy_created',
      `Created isolated Test Mode copy (${candidate}) from invoice ${src.number}.`,
    )
    return createdId
  })
  res.status(201).json({ id: copyId, invoice: await details(req.b, copyId) })
})
api.patch('/invoices/:id/preferences', async (req, res) => {
  const { phoneSchema, channelSchema } = await import('./domain.js')
  const v = z
    .object({
      phone: phoneSchema.optional().default(''),
      whatsapp_consent: z.boolean().optional().default(false),
      preferred_channel: channelSchema.optional().default('gmail'),
    })
    .refine((d) => d.preferred_channel === 'gmail' || (Boolean(d.phone) && d.whatsapp_consent), {
      message: 'A valid buyer WhatsApp number and consent are required for WhatsApp communication.',
      path: ['phone'],
    })
    .parse(req.body || {})
  await tx(async (db) => {
    const i = await editable(db, req.b, req.params.id)
    requireThat(!i.archived, 409, 'Invoice is archived.')
    await query(
      'UPDATE buyers SET phone=?,whatsapp_consent=?,preferred_channel=? WHERE business_id=? AND id=?',
      [v.phone || null, v.whatsapp_consent ? 1 : 0, v.preferred_channel, req.b, i.buyer_id],
      db,
    )
    await cancelDrafts(db, req.b, i.id, true)
    await activity(
      db,
      req.b,
      i.id,
      'buyer_preferences_updated',
      `Updated communication channel (${v.preferred_channel}${v.phone ? ', ' + v.phone : ''}).`,
    )
  })
  res.json({ ok: true })
})
api.patch('/invoices/:id/recovery-mode', async (req, res) => {
  const v = z
    .object({ mode: z.enum(['inherit', 'manual', 'automatic']) })
    .parse(req.body || {})
  await tx(async (db) => {
    const i = await editable(db, req.b, req.params.id)
    requireThat(!i.archived, 409, 'Invoice archived.')
    await query(
      'UPDATE invoices SET recovery_mode_override=? WHERE business_id=? AND id=?',
      [v.mode, req.b, i.id],
      db,
    )
    await activity(
      db,
      req.b,
      i.id,
      'recovery_mode_changed',
      `Owner set invoice recovery mode to ${v.mode}.`,
    )
  })
  res.json(await details(req.b, req.params.id))
})
api.post('/invoices/:id/retry-ai', async (req, res) => {
  const id = req.params.id
  await invoice(req.b, id)
  await query(
    "UPDATE business_settings SET ai_needs_attention=0,ai_circuit_open_until=NULL WHERE business_id=?",
    [req.b],
  )
  await query(
    "UPDATE ai_jobs SET status='Queued',next_retry_at=UTC_TIMESTAMP() WHERE business_id=? AND invoice_id=? AND status IN ('Retry scheduled','Failed','Owner review required')",
    [req.b, id],
  )
  const pending = await one(
    "SELECT e.id FROM emails e LEFT JOIN agent_runs r ON r.email_id=e.id WHERE e.business_id=? AND e.invoice_id=? AND e.direction='Incoming' AND (r.id IS NULL OR e.analysis='Review' OR r.state='Failed') ORDER BY e.id DESC LIMIT 1",
    [req.b, id],
  )
  res.json(await runAgent(req.b, id, pending ? 'Reply' : 'Manual', pending?.id || null, true))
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
  if (req.query.preview === '1' && d.mime === 'application/pdf') {
    res
      .set('Content-Security-Policy', "sandbox; default-src 'none'")
      .set('Content-Disposition', 'inline')
      .type('pdf')
      .send(d.bytes)
  } else res.attachment(d.name).type(d.mime).send(d.bytes)
})
api.delete('/invoices/:id/documents/:doc', async (req, res) => {
  await tx(async (db) => {
    const i = await editable(db, req.b, req.params.id)
    const d = await one(
      'SELECT id, name FROM documents WHERE business_id=? AND invoice_id=? AND id=?',
      [req.b, i.id, req.params.doc],
      db,
    )
    requireThat(d, 404, 'Document not found.')
    await query(
      "UPDATE approvals SET state=IF(state='Pending' AND kind='Document','Cancelled',state),document_id=NULL WHERE business_id=? AND invoice_id=? AND document_id=?",
      [req.b, i.id, d.id],
      db,
    )
    await query(
      'UPDATE payments SET document_id=NULL WHERE business_id=? AND invoice_id=? AND document_id=?',
      [req.b, i.id, d.id],
      db,
    )
    await query(
      'UPDATE emails SET document_id=NULL WHERE business_id=? AND invoice_id=? AND document_id=?',
      [req.b, i.id, d.id],
      db,
    )
    await query(
      'DELETE FROM documents WHERE business_id=? AND invoice_id=? AND id=?',
      [req.b, i.id, d.id],
      db,
    )
    await activity(db, req.b, i.id, 'document_deleted', 'Owner deleted document: ' + d.name)
  })
  res.json({ ok: true })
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
  const updated = await tx((db) => recordPayment(db, req.b, req.params.id, v))
  await retireStaleCreatedLinks(req.b, req.params.id).catch(() => {})
  res.status(201).json(updated)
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
api.get('/invoices/:id/payment-links', async (req, res) => {
  await invoice(req.b, req.params.id)
  res.json(await listInvoicePaymentLinks(req.b, req.params.id))
})
api.post('/invoices/:id/payment-link', async (req, res) => {
  const v = z
    .object({
      acceptPartial: z.boolean().optional(),
      expiryDays: z.number().int().min(1).max(90).optional(),
      forceNew: z.boolean().optional(),
      requestKey: z.string().trim().min(1).max(80).optional(),
    })
    .parse(req.body || {})
  const result = await getOrCreatePaymentLink(req.b, req.params.id, v)
  res.status(result.reused || result.alreadyPaid ? 200 : 201).json(result)
})
api.post('/invoices/:id/payment-link/cancel', async (req, res) => {
  const v = z
    .object({ linkId: z.number().int().positive().optional() })
    .parse(req.body || {})
  res.json(await cancelPaymentLink(req.b, req.params.id, v.linkId))
})
api.post('/invoices/:id/payment-link/retry-generation', async (req, res) => {
  const id = Number(req.params.id)
  const opts = z
    .object({
      prepareReply: z.boolean().optional().default(true),
    })
    .parse(req.body || {})

  return exclusive(`duespilot:plink-retry:${req.b}:${id}`, async () => {
    const created = await getOrCreatePaymentLink(req.b, id)
    const s = await settings(req.b)
    let autoDispatchId = null

    const outcome = await tx(async (db) => {
      const inv = await details(req.b, id, db)
      const openTasks = await query(
        `SELECT id, kind, detail FROM followup_tasks
         WHERE business_id=? AND invoice_id=? AND state='Pending'
           AND (
             kind='Payment Review'
             OR (
               kind='Clarification' AND (
                 LOWER(detail) LIKE '%payment link%'
                 OR LOWER(detail) LIKE '%test mode%'
                 OR LOWER(detail) LIKE '%live production%'
                 OR LOWER(detail) LIKE '%environment%'
                 OR LOWER(detail) LIKE '%classification%'
               )
             )
           )`,
        [req.b, id],
        db,
      )
      const taskIds = openTasks.map((t) => t.id)
      if (taskIds.length) {
        await query(
          `UPDATE followup_tasks SET state='Completed' WHERE business_id=? AND id IN (${taskIds.map(() => '?').join(',')})`,
          [req.b, ...taskIds],
          db,
        )
      }

      if (created.alreadyPaid || !created.link?.short_url) {
        await activity(
          db,
          req.b,
          id,
          'payment_link_retry_succeeded',
          'Invoice is already settled with zero balance due; cleared open payment review tasks.',
        )
        return {
          ok: true,
          alreadyPaid: true,
          link: null,
          reused: false,
          resolvedTasks: taskIds.length,
          duplicatePrevented: false,
          draftId: null,
        }
      }

      const link = created.link
      const shortPattern = `%${link.short_url}%`
      const existingShare = await one(
        `SELECT id, state FROM approvals
         WHERE business_id=? AND invoice_id=? AND kind='PaymentLink'
           AND (payment_link_id=? OR body LIKE ?)
           AND state IN ('Pending','Sending','Sent','Accepted','Simulated','Uncertain')
         ORDER BY id DESC LIMIT 1`,
        [req.b, id, link.id, shortPattern],
        db,
      )
      const existingSentEmail = await one(
        `SELECT id FROM emails
         WHERE business_id=? AND invoice_id=? AND direction='Outgoing' AND body LIKE ?
         ORDER BY id DESC LIMIT 1`,
        [req.b, id, shortPattern],
        db,
      )

      if (existingShare || existingSentEmail) {
        await activity(
          db,
          req.b,
          id,
          'payment_link_retry_succeeded',
          `Verified active Razorpay link ${link.provider_payment_link_id} without preparing a duplicate send.`,
        )
        return {
          ok: true,
          alreadyPaid: false,
          link,
          reused: Boolean(created.reused),
          resolvedTasks: taskIds.length,
          duplicatePrevented: true,
          draftId: null,
        }
      }

      const latestIncoming = (inv.emails || []).find((e) => e.direction === 'Incoming') || null
      const buyerAskedForLink =
        Boolean(latestIncoming) &&
        /(payment\s*link|pay\s*link|rzp|razorpay|send\s+(me\s+)?(the\s+)?link|share\s+(the\s+)?link|want\s+to\s+pay|ready\s+to\s+pay|pay\s*(right\s*now|now|today|online))/i.test(
          latestIncoming.normalized_body || latestIncoming.body || '',
        )
      const hadBuyerClarification = openTasks.some((t) => /buyer requested/i.test(t.detail || ''))

      let draftId = null
      if (
        opts.prepareReply &&
        (buyerAskedForLink || hadBuyerClarification) &&
        !inv.pending &&
        s.active &&
        !inv.archived &&
        !inv.paused
      ) {
        const channel = selectResponseChannel(inv, latestIncoming)
        const transport = channel === 'whatsapp' ? 'WhatsApp' : 'Gmail'
        if (transport === 'WhatsApp' || mode(s) === 'Gmail') {
          const isTestTx = Boolean(link.is_test || inv.is_test || link.provider_mode === 'test')
          const subject = `Payment Link — Invoice ${inv.number} (INR ${inv.outstanding} due)`
          const original = await one(
            "SELECT id FROM documents WHERE business_id=? AND invoice_id=? AND kind='Original' ORDER BY id LIMIT 1",
            [req.b, inv.id],
            db,
          )
          const body = [
            `Dear ${inv.buyer},`,
            '',
            `Please find below the secure Razorpay payment link for Invoice ${inv.number} (due ${inv.due}).`,
            `Total balance due: INR ${inv.outstanding}`,
            ...(link.is_tranche
              ? [
                  `Installment payment link amount: INR ${link.amount} (gateway per-transaction limit; remaining balance can be settled with a follow-up link)`,
                ]
              : []),
            '',
            'You can complete the payment using the secure Razorpay link below:',
            link.short_url,
            ...(isTestTx ? ['', 'Razorpay Test Mode — No real money will be deducted.'] : []),
            '',
            'Regards,',
            s.name,
          ].join('\n')
          const effMode = getEffectiveRecoveryMode(s, inv)
          const policyDecision = effMode.effectiveMode === 'automatic' ? 'auto_send' : 'manual_review'
          const r = await query(
            "INSERT INTO approvals(business_id,invoice_id,kind,address,subject,body,reason,document_id,payment_link_id,balance,transport,policy_decision,policy_reason) VALUES(?,?,'PaymentLink',?,?,?,?,?,?,?,?,?,?)",
            [
              req.b,
              inv.id,
              transport === 'WhatsApp' ? inv.buyer_phone || inv.email : inv.email,
              subject,
              body,
              'Prepared payment link reply after resolving invoice environment.',
              original?.id || null,
              link.id,
              inv.outstanding,
              transport,
              policyDecision,
              policyDecision === 'auto_send'
                ? 'Retried payment link request under Automatic mode.'
                : 'Owner review required in Manual mode.',
            ],
            db,
          )
          draftId = r.insertId
          if (policyDecision === 'auto_send') autoDispatchId = draftId
        }
      }

      await activity(
        db,
        req.b,
        id,
        'payment_link_retry_succeeded',
        `Razorpay payment link ${link.provider_payment_link_id} verified and resolved ${taskIds.length} review task(s).`,
      )

      return {
        ok: true,
        alreadyPaid: false,
        link,
        reused: Boolean(created.reused),
        resolvedTasks: taskIds.length,
        duplicatePrevented: false,
        draftId,
      }
    })

    let dispatched = null
    if (autoDispatchId) {
      dispatched = await dispatchAutomaticApproval(req.b, autoDispatchId).catch((err) => ({
        error: err.message,
      }))
    }
    res.json({ ...outcome, dispatched })
  })
})
api.post('/invoices/:id/payment-link/share', async (req, res) => {
  const created = await getOrCreatePaymentLink(req.b, req.params.id)
  requireThat(!created.alreadyPaid, 409, 'Invoice is already settled with zero balance due.')
  const link = created.link
  const inv = await invoice(req.b, req.params.id)
  const s = await settings(req.b)
  requireThat(mode(s) === 'Gmail', 409, 'Connect your business Gmail mailbox first before preparing an email draft.')
  requireThat(s.active && !inv.archived && !inv.paused, 409, 'Invoice or recovery is paused.')
  requireThat(!inv.pending, 409, 'An email draft is already awaiting owner decision.')
  const isTestTx = Boolean(link.is_test || inv.is_test)
  const subject = `Payment Link — Invoice ${inv.number} (INR ${inv.outstanding} due)`
  const original = await one(
    "SELECT id FROM documents WHERE business_id=? AND invoice_id=? AND kind='Original' ORDER BY id LIMIT 1",
    [req.b, inv.id],
  )
  const body = [
    `Dear ${inv.buyer},`,
    '',
    `Please find below the secure Razorpay payment link for Invoice ${inv.number} (due ${inv.due}).`,
    `Total balance due: INR ${inv.outstanding}`,
    ...(link.is_tranche
      ? [`Installment payment link amount: INR ${link.amount} (gateway per-transaction limit; remaining balance can be settled with a follow-up link)`]
      : []),
    '',
    `You can complete the payment using the secure Razorpay link below:`,
    link.short_url,
    ...(isTestTx ? ['', 'Razorpay Test Mode — No real money will be deducted.'] : []),
    '',
    `Regards,`,
    s.name,
  ].join('\n')
  const draftRes = await tx(async (db) => {
    const r = await query(
      "INSERT INTO approvals(business_id,invoice_id,kind,address,subject,body,reason,document_id,payment_link_id,balance,transport) VALUES(?,?,'PaymentLink',?,?,?,?,?,?,?,?)",
      [
        req.b,
        inv.id,
        inv.email,
        subject,
        body,
        'Owner requested payment link email draft for buyer approval.',
        original?.id || null,
        link.id,
        inv.outstanding,
        mode(s),
      ],
      db,
    )
    await activity(
      db,
      req.b,
      inv.id,
      'prepare_payment_link_email',
      `Prepared owner-approved email draft containing Razorpay payment link ${link.provider_payment_link_id}.`,
    )
    return r.insertId
  })
  res.status(201).json({ ok: true, draftId: draftRes, link })
})
api.post('/invoices/:id/payments/sync', async (req, res) =>
  res.json(await syncInvoicePayments(req.b, req.params.id)),
)
api.post('/invoices/:id/payment-links/retry', async (req, res) => {
  await assertWorkspaceAuthorized(req.b)
  await query(
    "UPDATE payment_link_operations SET status='Aborted',last_error='' WHERE business_id=? AND invoice_id=? AND status IN ('Pending','Uncertain')",
    [req.b, req.params.id],
  )
  await query("UPDATE payment_settings SET last_error='',polling_status='Active' WHERE business_id=?", [
    req.b,
  ])
  res.json(await syncInvoicePayments(req.b, req.params.id))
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
  const s = await settings(req.b)
  const messages = await query(
    `SELECT e.invoice_id,e.direction,e.transport,e.provider_status,e.body,e.normalized_body,e.created_at,e.processing_status,e.delivery_mode
     FROM emails e
     INNER JOIN (SELECT invoice_id,MAX(id) id FROM emails WHERE business_id=? GROUP BY invoice_id) latest ON e.id=latest.id`,
    [req.b],
  )
  const counts = await query(
    `SELECT invoice_id,
      SUM(CASE WHEN direction='Incoming' AND is_read=0 THEN 1 ELSE 0 END) unread_count,
      SUM(CASE WHEN direction='Outgoing' AND delivery_mode='Automatic' THEN 1 ELSE 0 END) auto_handled_count,
      SUM(CASE WHEN (direction='Incoming' AND processing_status IN ('Failed','Owner review required','Retry scheduled')) OR provider_status='Failed' THEN 1 ELSE 0 END) processing_error_count,
      SUM(CASE WHEN transport='Gmail' THEN 1 ELSE 0 END) gmail_count,
      SUM(CASE WHEN transport='WhatsApp' THEN 1 ELSE 0 END) whatsapp_count
     FROM emails WHERE business_id=? GROUP BY invoice_id`,
    [req.b],
  )
  const byInvoice = new Map(messages.map((m) => [m.invoice_id, m]))
  const countMap = new Map(counts.map((c) => [c.invoice_id, c]))
  res.json(
    rows
      .filter((i) => byInvoice.has(i.id) || i.pending || i.clarify || i.disputed || i.verifying)
      .map((i) => {
        const cnt = countMap.get(i.id) || {}
        const eff = getEffectiveRecoveryMode(s, i)
        return {
          ...i,
          latest: byInvoice.get(i.id),
          unread_count: Number(cnt.unread_count || 0),
          auto_handled_count: Number(cnt.auto_handled_count || 0),
          processing_error_count: Number(cnt.processing_error_count || 0),
          gmail_count: Number(cnt.gmail_count || 0),
          whatsapp_count: Number(cnt.whatsapp_count || 0),
          effective_mode: eff.effectiveMode,
        }
      })
      .sort((a, b) =>
        String(b.latest?.created_at || b.created_at).localeCompare(
          String(a.latest?.created_at || a.created_at),
        ),
      ),
  )
})
api.post('/inbox/:id/send', async (req, res) => {
  const v = z
    .object({
      channel: z.enum(['gmail', 'whatsapp']).optional().default('gmail'),
      subject: z.string().trim().max(250).regex(/^[^\r\n]*$/).optional().default(''),
      body: z.string().trim().min(1).max(6000),
      attachOriginal: z.boolean().optional(),
      includePaymentLink: z.boolean().optional(),
    })
    .refine((d) => d.channel === 'whatsapp' || d.subject.length > 0, {
      message: 'Subject is required for emails.',
      path: ['subject'],
    })
    .parse(req.body || {})
  const result = await sendManualEmail(req.b, req.params.id, v)
  await query("UPDATE emails SET is_read=1 WHERE business_id=? AND invoice_id=?", [req.b, req.params.id])
  res.status(201).json(result)
})
api.post('/inbox/:id/read', async (req, res) => {
  await invoice(req.b, req.params.id)
  await query("UPDATE emails SET is_read=1 WHERE business_id=? AND invoice_id=?", [req.b, req.params.id])
  res.json({ ok: true })
})
async function clearInvoiceConversation(db, businessId, invoiceId) {
  await editable(db, businessId, invoiceId)
  const evidenceDocs = await query(
    'SELECT DISTINCT ed.document_id FROM email_documents ed JOIN emails e ON e.id=ed.email_id WHERE e.business_id=? AND e.invoice_id=?',
    [businessId, invoiceId],
    db,
  )
  await query(
    'DELETE FROM agent_runs WHERE invoice_id IN (SELECT id FROM live_invoice_balances) AND business_id=? AND invoice_id=? AND email_id IS NOT NULL',
    [businessId, invoiceId],
    db,
  )
  await query(
    'DELETE FROM emails WHERE business_id=? AND invoice_id=?',
    [businessId, invoiceId],
    db,
  )
  await query(
    'DELETE FROM approvals WHERE business_id=? AND invoice_id=?',
    [businessId, invoiceId],
    db,
  )
  await query(
    "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND invoice_id=? AND state='Pending' AND kind IN ('Dispute','Verification','Clarification')",
    [businessId, invoiceId],
    db,
  )
  for (const row of evidenceDocs) {
    await query(
      "DELETE FROM documents WHERE business_id=? AND invoice_id=? AND id=? AND kind='Evidence'",
      [businessId, invoiceId, row.document_id],
      db,
    )
  }
  await activity(
    db,
    businessId,
    invoiceId,
    'inbox_cleared',
    'Owner deleted the inbox conversation.',
  )
}

api.get('/inbox/:id', async (req, res) => res.json(await details(req.b, req.params.id)))

api.delete('/inbox', async (req, res) => {
  const result = await tx(async (db) => {
    const rows = await query(
      `SELECT DISTINCT i.id FROM live_invoice_balances i
       WHERE i.business_id=? AND (
         EXISTS(SELECT 1 FROM emails e WHERE e.business_id=i.business_id AND e.invoice_id=i.id)
         OR EXISTS(SELECT 1 FROM approvals a WHERE a.business_id=i.business_id AND a.invoice_id=i.id)
         OR EXISTS(SELECT 1 FROM followup_tasks t WHERE t.business_id=i.business_id AND t.invoice_id=i.id AND t.state='Pending' AND t.kind IN ('Dispute','Verification','Clarification'))
       )`,
      [req.b],
      db,
    )
    for (const r of rows) {
      await clearInvoiceConversation(db, req.b, r.id)
    }
    return { cleared: rows.length }
  })
  res.json(result)
})

api.delete('/inbox/:id', async (req, res) => {
  await tx((db) => clearInvoiceConversation(db, req.b, req.params.id))
  res.json({ ok: true })
})
api.delete('/inbox/:id/messages/:emailId', async (req, res) => {
  await tx(async (db) => {
    const i = await editable(db, req.b, req.params.id)
    const msg = await one(
      'SELECT id FROM emails WHERE business_id=? AND invoice_id=? AND id=?',
      [req.b, i.id, req.params.emailId],
      db,
    )
    requireThat(msg, 404, 'Message not found.')
    const evidenceDocs = await query(
      'SELECT document_id FROM email_documents WHERE email_id=?',
      [msg.id],
      db,
    )
    await query(
      'DELETE FROM agent_runs WHERE invoice_id IN (SELECT id FROM live_invoice_balances) AND business_id=? AND invoice_id=? AND email_id=?',
      [req.b, i.id, msg.id],
      db,
    )
    await query(
      'DELETE FROM emails WHERE business_id=? AND invoice_id=? AND id=?',
      [req.b, i.id, msg.id],
      db,
    )
    for (const row of evidenceDocs) {
      await query(
        "DELETE FROM documents WHERE business_id=? AND invoice_id=? AND id=? AND kind='Evidence' AND NOT EXISTS (SELECT 1 FROM email_documents ed WHERE ed.document_id=documents.id)",
        [req.b, i.id, row.document_id],
        db,
      )
    }
  })
  res.json({ ok: true })
})
api.post('/inbox/sync', async (req, res) => {
  res.json(await syncInbox(req.b))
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
