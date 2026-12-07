import { z } from 'zod'
export const today = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
export const shiftDate = (day, n) =>
  new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
export const lateDays = (due, day = today()) =>
  Math.max(0, Math.round((Date.parse(day) - Date.parse(due)) / 86400000))
export const date = z.iso.date()
export const money = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(
    z
      .string()
      .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter a rupee amount with at most two decimal places.'),
  )
export function cents(value) {
  const [r, p = ''] = String(value).split('.')
  return BigInt(r) * 100n + BigInt(p.padEnd(2, '0'))
}
export function decimal(paise) {
  return paise / 100n + '.' + String(paise % 100n).padStart(2, '0')
}
export const email = z
  .email()
  .max(254)
  .transform((s) => s.toLowerCase())

export function normalizePhoneNumber(raw) {
  let n = String(raw ?? '').trim().replace(/[\s()-]/g, '')
  if (!n) return ''
  if (/^0[6-9]\d{9}$/.test(n)) n = n.slice(1)
  if (/^[6-9]\d{9}$/.test(n)) n = '+91' + n
  else if (/^91[6-9]\d{9}$/.test(n)) n = '+' + n
  else if (n.startsWith('00')) n = '+' + n.slice(2)
  return n
}

export function isValidPhoneNumber(normalized) {
  if (!normalized) return true
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) return false
  if (normalized.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(normalized)) return false
  return true
}

export const phoneSchema = z
  .union([z.string(), z.number()])
  .transform((v) => normalizePhoneNumber(v))
  .refine(
    (n) => isValidPhoneNumber(n),
    'Enter a valid phone number (e.g. +919876543210 or 10-digit Indian mobile).',
  )

export const channelSchema = z.enum(['gmail', 'whatsapp', 'both'])

export const invoiceSchema = z
  .object({
    number: z.string().trim().min(1).max(64),
    buyer: z.string().trim().min(1).max(150),
    email,
    phone: phoneSchema.optional().default(''),
    whatsapp_consent: z
      .union([z.boolean(), z.number(), z.string()])
      .transform((v) => v === true || v === 1 || /^(true|yes|1)$/i.test(String(v ?? '').trim()))
      .optional()
      .default(false),
    preferred_channel: channelSchema.optional().default('gmail'),
    issued: date,
    due: date,
    total: money,
    opening_paid: money,
    notes: z.string().trim().max(3000).default(''),
    is_test: z.boolean().default(false),
    currency: z.literal('INR').default('INR'),
    confirmed: z.literal(true),
    document_id: z.number().int().positive().optional(),
  })
  .refine((v) => v.due >= v.issued, {
    message: 'Due date precedes the invoice date.',
    path: ['due'],
  })
  .refine((v) => cents(v.total) > 0n && cents(v.opening_paid) <= cents(v.total), {
    message: 'Check the total and previously paid amount.',
    path: ['total'],
  })
  .refine((v) => v.preferred_channel === 'gmail' || (Boolean(v.phone) && Boolean(v.whatsapp_consent)), {
    message: 'A valid buyer WhatsApp number and consent are required for WhatsApp communication.',
    path: ['phone'],
  })
export const password = z
  .string()
  .min(10)
  .max(64)
  .regex(/[a-zA-Z]/, 'Include a letter.')
  .regex(/\d/, 'Include a number.')
  .refine((s) => Buffer.byteLength(s) <= 72, 'Password is too long.')
export function describe(row, day = today()) {
  const overdue = lateDays(row.due, day),
    paid = cents(row.outstanding) === 0n
  const financial = paid
    ? 'Paid'
    : cents(row.outstanding) < cents(row.total)
      ? 'Partially paid'
      : 'Unpaid'
  const recovery = paid
    ? 'Closed'
    : row.disputed
      ? 'Disputed'
      : row.verifying
        ? 'Verification pending'
        : row.paused || row.archived
          ? 'Paused'
          : row.pending
            ? 'Awaiting approval'
            : row.promised
              ? 'Payment promised'
              : row.sent
                ? 'Reminder sent'
                : overdue
                  ? 'Overdue'
                  : 'Pending'
  const priority =
    paid || row.archived || row.paused || row.disputed
      ? 0
      : overdue +
        Math.min(40, Math.floor(Number(row.outstanding) / 10000)) +
        (row.missed ? 40 : 0) -
        (row.sent ? 5 : 0)
  return {
    ...row,
    overdue,
    financial,
    recovery,
    priority,
    is_test: Boolean(row.is_test),
    has_test_payments: cents(row.test_verified || 0) > 0n,
    test_settled: Boolean(row.is_test && paid && cents(row.test_recovered || 0) > 0n),
  }
}
export function reminderBlock(i, s, day = today()) {
  if (
    !s.active ||
    i.archived ||
    i.paused ||
    i.disputed ||
    i.verifying ||
    i.clarify ||
    i.unread_reply ||
    i.promised ||
    cents(i.outstanding) === 0n
  )
    return 'Invoice or workspace is on hold.'
  if (!lateDays(i.due, day)) return 'The invoice is not overdue.'
  if (i.sent >= s.max_reminders) return 'Reminder limit reached.'
  if (i.last_sent && shiftDate(i.last_sent, s.interval_days) > day)
    return 'The reminder interval has not elapsed.'
  return null
}
