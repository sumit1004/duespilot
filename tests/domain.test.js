import test from 'node:test'
import assert from 'node:assert/strict'
import {
  today,
  lateDays,
  cents,
  decimal,
  describe,
  reminderBlock,
  invoiceSchema,
  normalizePhoneNumber,
  isValidPhoneNumber,
} from '../backend/domain.js'
import { matchMessage } from '../backend/mail.js'
import { mode, permitted } from '../backend/transport.js'
test('Kolkata midnight and due-today boundary', () => {
  assert.equal(today(new Date('2026-01-01T18:30:00Z')), '2026-01-02')
  assert.equal(lateDays('2026-01-02', '2026-01-02'), 0)
  assert.equal(lateDays('2025-12-31', '2026-01-02'), 2)
})
test('paise arithmetic remains exact at the DECIMAL limit', () => {
  assert.equal(decimal(cents('999999999999.99') - cents('0.10')), '999999999999.89')
})
test('claims and dispute flags leave the ledger intact', () => {
  const r = describe({
    total: '100.00',
    outstanding: '80.00',
    verifying: 1,
    disputed: 1,
    due: '2025-01-01',
  })
  assert.equal(r.financial, 'Partially paid')
  assert.equal(r.recovery, 'Disputed')
  assert.equal(r.outstanding, '80.00')
})
test('reminders respect holds, future dates, attempts and spacing', () => {
  const s = { active: 1, max_reminders: 3, interval_days: 3 },
    i = { outstanding: '18', due: '2026-01-01', sent: 0 }
  for (const change of [
    { paused: 1 },
    { archived: 1 },
    { disputed: 1 },
    { promised: 1 },
    { verifying: 1 },
    { clarify: 1 },
    { outstanding: '0' },
    { sent: 3 },
    { due: '2026-01-05' },
    { last_sent: '2026-01-03' },
  ])
    assert.ok(reminderBlock({ ...i, ...change }, s, '2026-01-05'))
  assert.equal(reminderBlock(i, s, '2026-01-05'), null)
})
test('exact invoice references and expected sender are required', () => {
  const rows = [
    { id: 1, number: 'INV.1', email: 'a@test.invalid' },
    { id: 2, number: 'INV.11', email: 'a@test.invalid' },
  ]
  assert.deepEqual(matchMessage(rows, 'a@test.invalid', 'Re: INV.11', '', [], []), [2])
  assert.deepEqual(matchMessage(rows, 'a@test.invalid', 'INVX1', '', [], []), [])
  assert.deepEqual(matchMessage(rows, 'b@test.invalid', 'INV.1', '', [], []), [])
  assert.deepEqual(
    matchMessage(
      rows,
      'a@test.invalid',
      'reply',
      '',
      ['<a>'],
      [{ invoice_id: 1, message_id: '<a>' }],
    ),
    [1],
  )
  assert.deepEqual(matchMessage(rows, 'a@test.invalid', 'INV.1 and INV.11', '', [], []), [1, 2])
})
test('opening balance requires explicit confirmation and paid amount', () => {
  const base = {
    number: 'A',
    buyer: 'B',
    email: 'b@example.invalid',
    issued: '2026-01-01',
    due: '2026-01-02',
    total: '100',
    opening_paid: '10',
    confirmed: true,
  }
  assert.ok(invoiceSchema.safeParse(base).success)
  for (const change of [
    { confirmed: false },
    { opening_paid: '101' },
    { opening_paid: '' },
    { total: '1.001' },
    { due: '2026-02-30' },
    { email: '' },
  ])
    assert.equal(invoiceSchema.safeParse({ ...base, ...change }).success, false)
})
test('legacy demo cannot use Gmail', () =>
  assert.equal(mode({ demo: 1, mailbox: process.env.EMAIL_USER }), 'Email not connected'))

test('buyer phone normalization validates E.164 and Indian numbers cleanly', () => {
  assert.equal(normalizePhoneNumber('98765 43210'), '+919876543210')
  assert.equal(normalizePhoneNumber('09876543210'), '+919876543210')
  assert.equal(normalizePhoneNumber('+1 415 555 0199'), '+14155550199')
  assert.equal(isValidPhoneNumber(normalizePhoneNumber('invalid-phone')), false)
  assert.equal(isValidPhoneNumber('+919876543210'), true)
  assert.equal(isValidPhoneNumber('123'), false)
  const base = {
    number: 'WA-INV-1',
    buyer: 'Test Buyer',
    email: 'buyer@example.invalid',
    issued: '2026-01-01',
    due: '2026-01-10',
    total: '100',
    opening_paid: '0',
    confirmed: true,
    phone: '9876543210',
    whatsapp_consent: true,
    preferred_channel: 'whatsapp',
  }
  const parsed = invoiceSchema.safeParse(base)
  assert.equal(parsed.success, true)
  assert.equal(parsed.data.phone, '+919876543210')
  assert.equal(parsed.data.preferred_channel, 'whatsapp')
  assert.equal(invoiceSchema.safeParse({ ...base, phone: '', preferred_channel: 'whatsapp' }).success, false)
})
