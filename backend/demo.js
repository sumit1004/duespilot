import { randomBytes, randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { query, one, tx, activity, env } from './db.js'
import { createInvoice, recordPayment, task } from './ledger.js'
import { today, shiftDate } from './domain.js'
import { makePDF } from './files.js'
export async function workspace(db, { name, business, email, hash, demo = false }) {
  const user = await query(
    'INSERT INTO users(name,email,password_hash) VALUES(?,?,?)',
    [name, email, hash],
    db,
  )
  const row = await query(
    'INSERT INTO businesses(user_id,name,demo) VALUES(?,?,?)',
    [user.insertId, business, demo],
    db,
  )
  await query(
    'INSERT INTO business_settings(business_id,interval_days,max_reminders) VALUES(?,?,?)',
    [
      row.insertId,
      Math.max(1, Math.min(90, Number(env.DEFAULT_FOLLOWUP_DAYS) || 3)),
      Math.max(1, Math.min(10, Number(env.MAX_FOLLOWUP_ATTEMPTS) || 3)),
    ],
    db,
  )
  return { user: user.insertId, b: row.insertId }
}
export const samples = [
  ['Forma Studio', '68400', -18],
  ['Olive & Oak', '42800', -9],
  ['Meridian Works', '96500', -23],
  ['Papertrail Co.', '27500', 5],
  ['Kite Collective', '58000', -12],
  ['Terrace Supply', '72500', -4],
  ['Field Office', '34000', 9],
  ['Canvas House', '49500', -6],
  ['Eastbank Press', '36000', -2],
]
export async function samplePDF(v) {
  return makePDF('Invoice ' + v.number, [
    [
      'Northline Studio | Fictional sample',
      [
        'Invoice number: ' + v.number,
        'Buyer: ' + v.buyer,
        'Email: ' + v.email,
        'Invoice date: ' + v.issued,
        'Due date: ' + v.due,
        'Total INR: ' + v.total,
      ],
    ],
  ])
}
export function sampleRow(n) {
  const [buyer, total, offset] = samples[n]
  return {
    number: 'NL-' + (1042 + n),
    buyer,
    email: 'accounts' + (n + 1) + '@example.invalid',
    issued: shiftDate(today(), -35),
    due: shiftDate(today(), offset),
    total,
    opening_paid: '0',
    confirmed: true,
  }
}
export async function seedDemo(db, b) {
  for (let n = 0; n < samples.length; n++) {
    const v = sampleRow(n),
      id = await createInvoice(db, b, v)
    const pdf = await samplePDF(v)
    const doc = await query(
      "INSERT INTO documents(business_id,invoice_id,name,kind,mime,bytes) VALUES(?,?,?,'Original','application/pdf',?)",
      [b, id, v.number + '.pdf', pdf],
      db,
    )
    if ([0, 1, 4, 7].includes(n)) {
      const message =
        'Hello ' +
        v.buyer +
        ',\n\nCould you confirm the expected payment date for invoice ' +
        v.number +
        '? Our records show INR ' +
        v.total +
        ' outstanding. The invoice is attached for your reference.\n\nThank you,\nNorthline Studio'
      const subject = 'Payment follow-up for ' + v.number
      await query(
        "INSERT INTO approvals(business_id,invoice_id,kind,address,subject,body,reason,document_id,balance,transport,state) VALUES(?,?,'Reminder',?,?,?,'Fictional example draft for owner review.',?,?,'Simulated',?)",
        [
          b,
          id,
          v.email,
          subject,
          message,
          doc.insertId,
          v.total,
          n === 0 ? 'Pending' : 'Simulated',
        ],
        db,
      )
      if (n !== 0)
        await query(
          "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id,document_id) VALUES(?,?,'Outgoing','Simulated',?,?,?,?,?)",
          [b, id, v.email, subject, message, randomUUID(), doc.insertId],
          db,
        )
    }
    if (n === 1) {
      const d = shiftDate(today(), 3)
      await query(
        'INSERT INTO payment_commitments(business_id,invoice_id,amount,promised_on) VALUES(?,?,?,?)',
        [b, id, v.total, d],
        db,
      )
      await task(
        db,
        b,
        id,
        'Commitment',
        shiftDate(d, 1),
        'Verify the promised payment.',
        'sample-promise',
      )
    }
    if (n === 2 || n === 8)
      await recordPayment(db, b, id, {
        confirmed: true,
        amount: n === 2 ? '25000' : v.total,
        paid_on: today(),
        method: 'Bank transfer',
        reference: 'SAMPLE-' + n,
        request_key: randomUUID(),
      })
    if (n === 4 || n === 7 || n === 1) {
      const reason =
        n === 4
          ? 'Buyer questions the quantity billed on the second line item.'
          : n === 7
            ? 'Buyer reports a bank transfer. Please verify receipt.'
            : 'We will pay INR ' + v.total + ' on ' + shiftDate(today(), 3) + '.'
      await query(
        "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id) VALUES(?,?,'Incoming','Simulated',?,?,?,?)",
        [b, id, v.email, 'Re: ' + v.number, reason, randomUUID()],
        db,
      )
      if (n !== 1)
        await task(
          db,
          b,
          id,
          n === 4 ? 'Dispute' : 'Verification',
          today(),
          reason,
          'sample-review',
        )
    }
  }
}
export async function newDemo() {
  const hash = await bcrypt.hash(randomBytes(32).toString('hex'), 10)
  return tx(async (db) => {
    const owner = await workspace(db, {
      name: 'Aarav Shah',
      business: 'Northline Studio',
      email: randomUUID() + '@demo.invalid',
      hash,
      demo: true,
    })
    await seedDemo(db, owner.b)
    return owner
  })
}
