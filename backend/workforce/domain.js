import { z } from 'zod'
import * as XLSX from 'xlsx'
import { parse } from 'csv-parse/sync'
import { normalizeDateValue } from '../ingest.js'
import { money, cents, decimal } from '../domain.js'
import { requireThat } from '../db.js'
export const headers = {
  code: 'Worker ID',
  name: 'Full name',
  mobile: 'Mobile number',
  email: 'Email address',
  department: 'Department',
  designation: 'Designation',
  joined: 'Joining date',
  salary: 'Monthly salary',
  pay_day: 'Salary payment day',
  language: 'Preferred language',
  consent: 'Notification consent',
  active: 'Active status',
}
export const templates = {
  welcome: ['Welcome to {company}, {name}!', '{name}, {company} में आपका स्वागत है।'],
  meeting: [
    'Hello {name}, a meeting is scheduled for {department}.',
    'नमस्ते {name}, {department} की बैठक निर्धारित है।',
  ],
  holiday: [
    'Hello {name}, {company} has announced a holiday.',
    'नमस्ते {name}, {company} ने अवकाश घोषित किया है।',
  ],
  deadline: [
    'Hello {name}, please check your upcoming work deadline.',
    'नमस्ते {name}, कृपया अपने काम की समय सीमा देखें।',
  ],
  salary: [
    'Hello {name}, your salary update is available from {company}.',
    'नमस्ते {name}, आपका वेतन अपडेट {company} से उपलब्ध है।',
  ],
  confirmation: [
    'Hello {name}, {company} verified your salary payment.',
    'नमस्ते {name}, {company} ने आपके वेतन भुगतान की पुष्टि की है।',
  ],
  general: [
    'Hello {name}, an announcement from {company}.',
    'नमस्ते {name}, {company} की ओर से एक सूचना।',
  ],
}
const clean = (v) => String(v ?? '').trim()
export function phone(v) {
  let n = clean(v).replace(/[\s()-]/g, '')
  if (/^0[6-9]\d{9}$/.test(n)) n = n.slice(1)
  if (/^\d{10}$/.test(n)) n = '+91' + n
  else if (/^91\d{10}$/.test(n)) n = '+' + n
  else if (n.startsWith('00')) n = '+' + n.slice(2)
  return n
}
function flag(v, def, status = false) {
  if (status && /^active$/i.test(v)) return true
  if (status && /^inactive$/i.test(v)) return false
  if (v == null || v === '') return def
  if (/^(true|yes|1)$/i.test(v)) return true
  if (/^(false|no|0)$/i.test(v)) return false
  return v
}
const schema = z.object({
  code: z.string().max(64),
  name: z.string().min(1).max(120),
  mobile: z
    .string()
    .regex(/^(?:\+[1-9]\d{7,14})?$/)
    .refine(
      (n) => !n.startsWith('+91') || /^\+91[6-9]\d{9}$/.test(n),
      'Enter a valid Indian mobile number.',
    ),
  email: z.union([z.literal(''), z.email().max(254)]),
  department: z.string().max(100),
  designation: z.string().max(100),
  joined: z.union([z.literal(''), z.iso.date()]),
  salary: money,
  pay_day: z.coerce.number().int().min(1).max(31),
  language: z.enum(['English', 'Hindi']),
  consent: z.boolean(),
  active: z.boolean(),
})
export function worker(v) {
  const row = Object.fromEntries(Object.keys(headers).map((k) => [k, clean(v[k])]))
  row.email = row.email.toLowerCase()
  row.mobile = phone(row.mobile)
  row.salary = row.salary.replaceAll(',', '') || '0'
  row.pay_day ||= '1'
  row.language = /^(hi|hindi|हिन्दी|हिंदी)$/i.test(row.language)
    ? 'Hindi'
    : /^en(glish)?$/i.test(row.language) || !row.language
      ? 'English'
      : row.language
  row.active = flag(v.active, true, true)
  row.consent = flag(v.consent, false)
  return schema.parse(row)
}
export function preview(input, existing) {
  const seen = new Map()
  return input.map((raw) => {
    try {
      const v = worker(raw)
      for (const k of ['code', 'email', 'mobile'])
        if (v[k]) {
          const key = k + ':' + v[k].toLowerCase()
          requireThat(
            !seen.has(key) &&
              !existing.some((w) => String(w[k] || '').toLowerCase() === v[k].toLowerCase()),
            422,
            'Duplicate ' + headers[k],
          )
        }
      for (const k of ['code', 'email', 'mobile'])
        if (v[k]) seen.set(k + ':' + v[k].toLowerCase(), true)
      return { row: v, error: '' }
    } catch (e) {
      return {
        row: raw,
        error: e.issues?.map((i) => headers[i.path[0]] + ' — ' + i.message).join('; ') || e.message,
      }
    }
  })
}
const norm = (v) =>
  clean(v)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
function checkWorkbookSize(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([80, 75, 5, 6]))
  requireThat(end >= 0 && end + 22 <= buffer.length, 422, 'Invalid Excel archive.')
  const count = buffer.readUInt16LE(end + 10)
  let off = buffer.readUInt32LE(end + 16),
    bytes = 0
  requireThat(count <= 2000, 422, 'Excel archive contains too many parts.')
  for (let i = 0; i < count; i++) {
    requireThat(
      off + 46 <= end && buffer.readUInt32LE(off) === 0x02014b50,
      422,
      'Invalid Excel directory.',
    )
    bytes += buffer.readUInt32LE(off + 24)
    requireThat(bytes <= 24 * 1024 * 1024, 422, 'Expanded workbook exceeds 24 MB.')
    off +=
      46 +
      buffer.readUInt16LE(off + 28) +
      buffer.readUInt16LE(off + 30) +
      buffer.readUInt16LE(off + 32)
  }
}
export function parseSheet(file) {
  requireThat(
    file?.size > 0 && file.size <= 3 * 1024 * 1024,
    422,
    'Select a spreadsheet up to 3 MB.',
  )
  let sheets,
    date1904 = false,
    workbookSheets = []
  if (/\.csv$/i.test(file.originalname)) {
    sheets = [parse(file.buffer, { bom: true, skip_empty_lines: true, max_record_size: 8192 })]
  } else {
    requireThat(
      /\.xlsx?$/i.test(file.originalname) &&
        (file.buffer.readUInt16LE(0) === 0x4b50 || file.buffer.readUInt16BE(0) === 0xd0cf),
      422,
      'Expected an Excel workbook.',
    )
    if (file.buffer.readUInt16LE(0) === 0x4b50) checkWorkbookSize(file.buffer)
    const wb = XLSX.read(file.buffer, { type: 'buffer', sheetRows: 1002 })
    date1904 = !!wb.Workbook?.WBProps?.date1904
    requireThat(wb.SheetNames.length <= 25, 422, 'Use at most 25 worksheets.')
    sheets = wb.SheetNames.map((n) => {
      const sheet = wb.Sheets[n]
      workbookSheets.push(sheet)
      const range = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1')
      requireThat(
        range.e.c < 64 && range.e.r <= 1000,
        422,
        'Use at most 64 columns and 1,000 worker rows per sheet.',
      )
      return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true })
    })
  }
  const aliases = {
    workername: 'name',
    employeeid: 'code',
    employeename: 'name',
    phonenumber: 'mobile',
    phone: 'mobile',
    salaryday: 'pay_day',
    status: 'active',
    startdate: 'joined',
    salaryamount: 'salary',
  }
  for (const [k, v] of Object.entries(headers)) {
    aliases[norm(k)] = k
    aliases[norm(v)] = k
  }
  const rows = []
  for (const [index, [first, ...rest]] of sheets.entries()) {
    if (!first?.some((k) => aliases[norm(k)] === 'name')) continue
    const keys = first.map((k) => aliases[norm(k)])
    for (const [iRow, cells] of rest.entries()) {
      if (cells.every((c) => clean(c) === '')) continue
      const v = Object.fromEntries(
        keys.flatMap((k, i) =>
          k
            ? [
                [
                  k,
                  k === 'joined'
                    ? normalizeDateValue(cells[i], {
                        date1904,
                        allowExcelSerial: !/\.csv$/i.test(file.originalname),
                      }).value || clean(cells[i])
                    : ['code', 'mobile'].includes(k) &&
                        typeof cells[i] === 'number' &&
                        /^0+\d+$/.test(
                          workbookSheets[index]?.[XLSX.utils.encode_cell({ r: iRow + 1, c: i })]
                            ?.w || '',
                        )
                      ? workbookSheets[index][XLSX.utils.encode_cell({ r: iRow + 1, c: i })].w
                      : clean(cells[i]),
                ],
              ]
            : [],
        ),
      )
      rows.push(v)
    }
  }
  requireThat(
    rows.length > 0 && rows.length <= 1000,
    422,
    'Include a Full name column and 1–1000 rows.',
  )
  return rows
}
export function templateFile() {
  const sheet = XLSX.utils.aoa_to_sheet([Object.values(headers)])
  for (let r = 1; r <= 1000; r++) {
    for (const c of [0, 2]) sheet[XLSX.utils.encode_cell({ r, c })] = { t: 's', v: '', z: '@' }
  }
  sheet['!ref'] = 'A1:L1001'
  sheet['!cols'] = Object.values(headers).map(() => ({ wch: 22 }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, 'Workers')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })
}
export function localMinute(zone, date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  )
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute
}
// Convert a wall-clock minute to UTC for the queue audit. The reminder rule releases
// jobs on its local clock, including the first available minute after a DST gap.
export function scheduledUtc(local,zone){
 const target=Date.parse(local+'Z');let at=target
 for(let i=0;i<3;i++){const difference=target-Date.parse(localMinute(zone,new Date(at))+'Z');if(!difference)break;at+=difference}
 return new Date(at).toISOString().slice(0,19).replace('T',' ')
}
export function nextDate(local, freq, anchor) {
  const d = new Date(local + 'Z')
  if (freq === 'monthly') {
    d.setUTCDate(1)
    d.setUTCMonth(d.getUTCMonth() + 1)
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
    d.setUTCDate(Math.min(last, anchor))
  } else d.setUTCDate(d.getUTCDate() + (freq === 'weekly' ? 7 : 1))
  return d.toISOString().slice(0, 16)
}
export function render(template, body, w, company) {
  let text = body || templates[template]?.[w.language === 'Hindi' ? 1 : 0]
  requireThat(text, 422, 'Write a message or select a template.')
  const rendered = text.replace(/\{(name|department|company)\}/gi, (_, k) => {
    const key = k.toLowerCase()
    if (key === 'company') return company || ''
    return w[key] || ''
  })
  requireThat(
    !/\{[a-z0-9_]+\}/i.test(rendered),
    422,
    'Remove unresolved placeholders. Supported variables are {name}, {department}, and {company}.',
  )
  return rendered
}
export { cents, decimal }
