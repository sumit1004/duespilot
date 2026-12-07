import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  headers,
  parseSheet,
  preview,
  worker,
  phone,
  templateFile,
  nextDate,
  render,
} from '../backend/workforce/domain.js'
import { readInstruction, checkedInterpretation } from '../backend/workforce/instructions.js'
const rows = [
  { id: 1, code: 'W1', name: 'Rahul Singh', department: 'Sales' },
  { id: 2, code: 'W2', name: 'Meera Patel', department: 'Operations' },
]
test('blank Excel template, XLS/XLSX dates, 120-row CSV, Indian mobiles and explicit consent', () => {
  assert.deepEqual(
    XLSX.utils.sheet_to_json(XLSX.read(templateFile()).Sheets.Workers, { header: 1 })[0],
    Object.values(headers),
  )
  for (const bookType of ['xls', 'xlsx']) {
    const b = XLSX.utils.book_new()
    const s = XLSX.utils.aoa_to_sheet([
      ['Worker ID', 'Full name', 'Phone', 'Joining date'],
      ['0010', 'Worker', '09876543210', 45292],
    ])
    XLSX.utils.book_append_sheet(b, s, 'Workers')
    const buffer = XLSX.write(b, { type: 'buffer', bookType })
    const r = worker(
      parseSheet({ buffer, size: buffer.length, originalname: 'staff.' + bookType })[0],
    )
    assert.equal(r.code, '0010')
    assert.equal(r.mobile, '+919876543210')
    assert.equal(r.joined, '2024-01-01')
    assert.equal(r.consent, false)
  }
  const buffer = Buffer.from(
    [
      'Full name,Worker ID',
      ...Array.from({ length: 120 }, (_, i) => 'Worker ' + i + ',00' + i),
    ].join('\n'),
  )
  const records = preview(parseSheet({ buffer, size: buffer.length, originalname: 'team.csv' }), [])
  assert.equal(records.length, 120)
  assert.ok(records.every((r) => !r.error))
  assert.equal(phone('0091 98765 43210'), '+919876543210')
  assert.throws(() => worker({ name: 'A', mobile: '+911234567890' }))
  assert.throws(() => worker({ name: 'A', consent: 'Active' }))
  assert.ok(
    preview(
      [
        { name: 'A', email: 'a@example.invalid' },
        { name: 'B', email: 'A@example.invalid' },
      ],
      [],
    )[1].error,
  )
})
test('deterministic Hindi personalization and anchored recurring dates', () => {
  assert.equal(
    render('welcome', '', { language: 'Hindi', name: 'Meera' }, 'Studio'),
    'Meera, Studio में आपका स्वागत है।',
  )
  assert.equal(nextDate('2028-01-31T10:00', 'monthly', 31), '2028-02-29T10:00')
  assert.equal(nextDate('2028-02-29T10:00', 'monthly', 31), '2028-03-31T10:00')
  assert.equal(nextDate('2028-02-28T10:00', 'weekly', 28), '2028-03-06T10:00')
})
test('owner instructions bind specific recipients and resolve local times without a model', () => {
  const s = (v, ws = rows) => readInstruction(v, ws, '2026-12-07T11:30')
  assert.deepEqual(s('Send a meeting reminder to all workers').ids, [1, 2])
  assert.equal(s('Send a holiday announcement to all workers').template, 'holiday')
  assert.deepEqual(s("Notify Rahul about tomorrow's meeting").ids, [1])
  assert.equal(
    s('Schedule a meeting reminder to the Sales department for Monday at 10 AM').at,
    '2026-12-14T10:00',
  )
  assert.throws(() => s('Send a meeting reminder to all workers except Rahul'))
  assert.throws(() =>
    s('Notify Rahul about tomorrow', [...rows, { ...rows[0], id: 3, name: 'Rahul Kumar' }]),
  )
  assert.throws(() => s('Schedule a reminder for Monday at 10 AM'))
  assert.throws(() =>
    checkedInterpretation({ template: 'general', body: 'Invented salary' }, 'requested phrase'),
  )
})
test('WhatsApp secret sealing round-trip, masking, and disconnect capabilities isolation', async () => {
  const { sealSecret, openSecret, maskSecret, capabilities } = await import('../backend/workforce/providers.js')
  const sealed = sealSecret('EAA-test-secret-token-4321')
  assert.ok(sealed && !sealed.includes('EAA-test-secret-token-4321'))
  assert.equal(openSecret(sealed), 'EAA-test-secret-token-4321')
  assert.equal(maskSecret('EAA-test-secret-token-4321'), '••••4321')
  const connected = capabilities({
    business_id: 99,
    demo: 0,
    wa_connected: 1,
    wa_disconnected: 0,
    wa_phone_id: '1234567890',
    wa_token_enc: sealed,
    wa_version: 'v21.0',
    wa_template_prefix: 'duespilot_',
    wa_display_number: '+91 98765 43210',
  })
  assert.equal(connected.cloud, true)
  assert.equal(connected.whatsapp.automaticAvailable, true)
  assert.equal(connected.whatsapp.tokenHint, '••••4321')
  assert.equal(JSON.stringify(connected).includes('EAA-test-secret-token-4321'), false)
  const disconnected = capabilities({
    business_id: 99,
    demo: 0,
    wa_connected: 0,
    wa_disconnected: 1,
    wa_phone_id: '1234567890',
    wa_token_enc: sealed,
    wa_version: 'v21.0',
  })
  assert.equal(disconnected.cloud, false)
  assert.equal(disconnected.whatsapp.disconnected, true)
  assert.equal(disconnected.whatsapp.cloudConfigured, true)
})
test('Workforce template placeholder guard and attachment validation', async () => {
  const { validateAttachmentFile, assertAttachmentSafeForRecipients } = await import(
    '../backend/workforce/attachments.js'
  )
  assert.throws(() => render('general', 'Hello {unknown_var}', { language: 'English', name: 'A' }, 'Co'))
  assert.equal(render('general', 'Hello {name} at {company}', { language: 'English', name: 'Meera' }, 'Studio'), 'Hello Meera at Studio')
  const png = validateAttachmentFile({
    originalname: 'schedule.png',
    buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
  })
  assert.equal(png.mime, 'image/png')
  const pdf = validateAttachmentFile({
    originalname: 'shift.pdf',
    buffer: Buffer.from('%PDF-1.4 sample\n%%EOF'),
  })
  assert.equal(pdf.mime, 'application/pdf')
  assert.throws(() =>
    validateAttachmentFile({
      originalname: 'fake.png',
      buffer: Buffer.from('NOT_A_PNG'),
    }),
  )
  assert.throws(() => assertAttachmentSafeForRecipients('payroll_ledger_dec.pdf', 3))
  assert.doesNotThrow(() => assertAttachmentSafeForRecipients('shift.pdf', 3))
})
