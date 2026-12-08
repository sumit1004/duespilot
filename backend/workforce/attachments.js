import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import { query, one, requireThat } from '../db.js'

export const MAX_WORKFORCE_ATTACHMENT_BYTES = 10 * 1024 * 1024

const CONFIDENTIAL_PAYROLL_RE =
  /(payroll[-_\s]?(ledger|register|sheet|export|report|summary)|salary[-_\s]?(register|master|sheet|all|export)|duespilot[-_\s]?evidence)/i

const ALLOWED_TYPES = [
  { ext: '.jpg', mime: 'image/jpeg', check: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: '.jpeg', mime: 'image/jpeg', check: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: '.png', mime: 'image/png', check: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  { ext: '.pdf', mime: 'application/pdf', check: (b) => b.subarray(0, 5).toString() === '%PDF-' },
  { ext: '.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: (b) => b.length >= 4 && b.readUInt16LE(0) === 0x4b50 },
  { ext: '.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: (b) => b.length >= 4 && b.readUInt16LE(0) === 0x4b50 },
  { ext: '.csv', mime: 'text/csv', check: (b) => b.length > 0 && !b.includes(0) },
  { ext: '.mp4', mime: 'video/mp4', check: (b) => b.length >= 12 && b.subarray(4, 8).toString('ascii') === 'ftyp' },
]

export function validateAttachmentFile(file) {
  requireThat(file?.buffer?.length, 400, 'Select a file to attach.')
  requireThat(
    file.buffer.length <= MAX_WORKFORCE_ATTACHMENT_BYTES,
    413,
    'Attachment exceeds the 10 MB limit.',
  )
  const rawName = String(file.originalname || 'attachment').trim()
  const safeName =
    rawName.replace(/[^\p{L}\p{N}. _-]/gu, '_').slice(-160) || 'attachment'
  const ext = extname(safeName).toLowerCase()
  const rule = ALLOWED_TYPES.find((t) => t.ext === ext)
  requireThat(
    rule && rule.check(file.buffer),
    422,
    'Unsupported or corrupted file. Supported types: JPG, JPEG, PNG, PDF, DOCX, XLSX, CSV, MP4.',
  )
  return {
    name: safeName,
    mime: rule.mime,
    sizeBytes: file.buffer.length,
    sha256: createHash('sha256').update(file.buffer).digest('hex'),
    data: file.buffer,
  }
}

export function assertAttachmentSafeForRecipients(attachmentName, recipientCount) {
  if (Number(recipientCount) > 1 && CONFIDENTIAL_PAYROLL_RE.test(String(attachmentName || ''))) {
    requireThat(
      false,
      422,
      'Confidential payroll or multi-worker financial documents cannot be broadcast to multiple workers.',
    )
  }
}

export async function saveAttachment(businessId, file) {
  const checked = validateAttachmentFile(file)
  const res = await query(
    `INSERT INTO workforce_attachments(business_id,name,mime,size_bytes,sha256,data,expires_at)
     VALUES(?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 HOUR))`,
    [businessId, checked.name, checked.mime, checked.sizeBytes, checked.sha256, checked.data],
  )
  return {
    id: res.insertId,
    name: checked.name,
    mime: checked.mime,
    size_bytes: checked.sizeBytes,
  }
}

export async function getAttachmentForBusiness(businessId, attachmentId, db) {
  return one(
    'SELECT id,business_id,name,mime,size_bytes,data FROM workforce_attachments WHERE business_id=? AND id=?',
    [businessId, attachmentId],
    db,
  )
}

export async function deleteUnusedAttachment(businessId, attachmentId) {
  const linked = await one(
    `SELECT id FROM workforce_notifications WHERE business_id=? AND attachment_id=?
     UNION ALL SELECT id FROM ops_tasks WHERE business_id=? AND (attachment_id=? OR submission_id=?) LIMIT 1`,
    [businessId, attachmentId, businessId, attachmentId, attachmentId],
  )
  requireThat(!linked, 409, 'Attachment is already linked to a task or notification.')
  const r = await query('DELETE FROM workforce_attachments WHERE business_id=? AND id=?', [
    businessId,
    attachmentId,
  ])
  requireThat(r.affectedRows, 404, 'Attachment not found.')
  return { ok: true }
}

export async function cleanupExpiredWorkforceAttachments() {
  await query(
    `DELETE a FROM workforce_attachments a
     WHERE a.expires_at IS NOT NULL AND a.expires_at < UTC_TIMESTAMP()
       AND NOT EXISTS (SELECT 1 FROM ops_tasks t WHERE t.business_id=a.business_id AND (t.attachment_id=a.id OR t.submission_id=a.id))
       AND NOT EXISTS (SELECT 1 FROM workforce_notifications n WHERE n.attachment_id=a.id)`,
  ).catch(() => {})
  await query(
    `DELETE a FROM workforce_attachments a
     WHERE a.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)
       AND NOT EXISTS (SELECT 1 FROM ops_tasks t WHERE t.business_id=a.business_id AND (t.attachment_id=a.id OR t.submission_id=a.id))
       AND EXISTS (SELECT 1 FROM workforce_notifications n WHERE n.attachment_id=a.id)
       AND NOT EXISTS (
         SELECT 1 FROM workforce_notifications n
         JOIN workforce_notification_recipients r ON r.notification_id=n.id
         WHERE n.attachment_id=a.id AND r.state IN ('Scheduled','Queued','Processing','Paused')
       )`,
  ).catch(() => {})
}
