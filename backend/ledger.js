import { query, one, requireThat, activity } from './db.js'
import { describe, today, shiftDate, cents, invoiceSchema } from './domain.js'
const select = `SELECT v.*,
 (SELECT COUNT(*) FROM approvals a WHERE a.invoice_id=v.id AND a.state IN ('Pending','Sending','Uncertain') AND NOT EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id)) pending,
 (SELECT COUNT(*) FROM approvals a WHERE a.invoice_id=v.id AND a.kind='Reminder' AND (a.state IN ('Accepted','Simulated') OR EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id AND r.outcome='Found in Sent'))) sent,
 (SELECT MAX(DATE(DATE_ADD(a.updated_at,INTERVAL 330 MINUTE))) FROM approvals a WHERE a.invoice_id=v.id AND a.kind='Reminder' AND (a.state IN ('Accepted','Simulated') OR EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id AND r.outcome='Found in Sent'))) last_sent,
 EXISTS(SELECT 1 FROM emails e WHERE e.invoice_id=v.id AND e.analysis='Pending') unread_reply,
 EXISTS(SELECT 1 FROM payment_commitments c WHERE c.invoice_id=v.id AND c.state='Promised') promised,
 EXISTS(SELECT 1 FROM payment_commitments c WHERE c.invoice_id=v.id AND c.state='Missed') missed,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Dispute') disputed,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Verification') verifying,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Clarification') clarify
 FROM invoice_balances v WHERE v.business_id=?`
export async function invoices(b, db) {
  return (await query(select + ' ORDER BY v.id DESC', [b], db)).map((r) => describe(r))
}
export async function invoice(b, id, db, lock = false) {
  if (lock)
    await one('SELECT id FROM invoices WHERE business_id=? AND id=? FOR UPDATE', [b, id], db)
  const r = await one(select + ' AND v.id=?', [b, id], db)
  requireThat(r, 404, 'Invoice not found.')
  return describe(r)
}
export const settings = (b, db) =>
  one(
    'SELECT s.*,b.name,b.demo,b.mailbox FROM business_settings s JOIN businesses b ON b.id=s.business_id WHERE s.business_id=?',
    [b],
    db,
  )
export async function details(b, id, db) {
  const i = await invoice(b, id, db)
  for (const table of [
    'emails',
    'payments',
    'payment_commitments',
    'followup_tasks',
    'approvals',
    'agent_actions',
    'documents',
  ]) {
    const columns =
      table === 'documents'
        ? 'id,name,kind,mime,created_at'
        : table === 'agent_actions'
          ? 'id,tool,summary,created_at'
          : '*'
    i[table] = await query(
      'SELECT ' +
        columns +
        ' FROM ' +
        table +
        ' WHERE business_id=? AND invoice_id=? ORDER BY id DESC',
      [b, id],
      db,
    )
  }
  const reconciled = await query(
    'SELECT r.approval_id,r.outcome FROM email_reconciliations r JOIN approvals a ON a.id=r.approval_id WHERE r.business_id=? AND a.invoice_id=?',
    [b, id],
    db,
  )
  for (const a of i.approvals)
    a.resolution = reconciled.find((r) => r.approval_id === a.id)?.outcome || null
  const attachments = await query(
    'SELECT l.email_id,d.id,d.name FROM email_documents l JOIN documents d ON d.id=l.document_id WHERE d.business_id=? AND d.invoice_id=?',
    [b, id],
    db,
  )
  for (const e of i.emails) e.attachments = attachments.filter((x) => x.email_id === e.id)
  return i
}
export async function task(db, b, id, kind, due, detail, key) {
  await query(
    'INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,task_key) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE detail=VALUES(detail), due=VALUES(due)',
    [b, id, kind, due, detail, key],
    db,
  )
}
export async function reminder(db, b, id, due) {
  await query(
    "INSERT INTO followup_tasks(business_id,invoice_id,kind,due,detail,task_key) VALUES(?,?,'Reminder',?,'Review eligibility for the next reminder','next-reminder') ON DUPLICATE KEY UPDATE due=VALUES(due),state='Pending'",
    [b, id, due],
    db,
  )
}
export async function createInvoice(db, b, input) {
  const v = invoiceSchema.parse(input)
  const buyer = await query(
    'INSERT INTO buyers(business_id,name,email) VALUES(?,?,?)',
    [b, v.buyer, v.email],
    db,
  )
  const { insertId: id } = await query(
    'INSERT INTO invoices(business_id,buyer_id,number,issued,due,total,opening_paid,notes) VALUES(?,?,?,?,?,?,?,?)',
    [b, buyer.insertId, v.number, v.issued, v.due, v.total, v.opening_paid, v.notes],
    db,
  )
  if (v.document_id) {
    const r = await query(
      "UPDATE documents SET invoice_id=? WHERE id=? AND business_id=? AND invoice_id IS NULL AND kind='Original'",
      [id, v.document_id, b],
      db,
    )
    requireThat(r.affectedRows, 409, 'Upload the original PDF again.')
  }
  if (cents(v.total) > cents(v.opening_paid)) await reminder(db, b, id, shiftDate(v.due, 1))
  await activity(db, b, id, 'invoice_created', 'Invoice and opening balance confirmed.')
  return id
}
export async function cancelDrafts(db, b, id, routineOnly = false) {
  await query(
    "UPDATE approvals SET state='Cancelled',version=version+1 WHERE business_id=? AND invoice_id=? AND state='Pending'" +
      (routineOnly ? " AND kind='Reminder'" : ''),
    [b, id],
    db,
  )
}
export async function editable(db, b, id) {
  const i = await invoice(b, id, db, true)
  const sending = await one(
    "SELECT id FROM approvals a WHERE business_id=? AND invoice_id=? AND state IN ('Sending','Uncertain') AND NOT EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id)",
    [b, id],
    db,
  )
  requireThat(!sending, 409, 'Resolve the uncertain email submission first.')
  return i
}
export async function recordPayment(db, b, id, v) {
  const i = await editable(db, b, id)
  requireThat(!i.archived, 409, 'Invoice is archived.')
  requireThat(
    v.confirmed === true && v.paid_on <= today(),
    400,
    'Confirm receipt and enter a payment date through today.',
  )
  const previous = await one(
    'SELECT id FROM payments WHERE business_id=? AND request_key=?',
    [b, v.request_key],
    db,
  )
  requireThat(!previous, 409, 'Payment already recorded.')
  requireThat(
    cents(v.amount) > 0n && cents(v.amount) <= cents(i.outstanding),
    409,
    'Amount exceeds the remaining balance or is zero.',
  )
  let doc = null
  if (v.receipt) {
    doc = (
      await query(
        "INSERT INTO documents(business_id,invoice_id,name,kind,mime,bytes) VALUES(?,?,?,'Receipt',?,?)",
        [b, id, v.receipt.name, v.receipt.mime, v.receipt.bytes],
        db,
      )
    ).insertId
  }
  await query(
    'INSERT INTO payments(business_id,invoice_id,amount,paid_on,method,reference,request_key,document_id) VALUES(?,?,?,?,?,?,?,?)',
    [b, id, v.amount, v.paid_on, v.method, v.reference || null, v.request_key, doc],
    db,
  )
  const full = cents(v.amount) === cents(i.outstanding)
  await cancelDrafts(db, b, id)
  const promises = await query(
    "SELECT id,amount FROM payment_commitments WHERE business_id=? AND invoice_id=? AND state IN ('Promised','Missed','Review')",
    [b, id],
    db,
  )
  const settled = full || (promises.length === 1 && cents(promises[0].amount) === cents(v.amount))
  await query(
    "UPDATE payment_commitments SET state=? WHERE business_id=? AND invoice_id=? AND state IN ('Promised','Missed','Review')",
    [settled ? 'Met' : 'Review', b, id],
    db,
  )
  await query(
    "UPDATE followup_tasks SET state='Completed' WHERE business_id=? AND invoice_id=? AND state='Pending' AND kind IN ('Verification','Commitment','Missed commitment')",
    [b, id],
    db,
  )
  if (
    !full &&
    (await one(
      "SELECT id FROM payment_commitments WHERE business_id=? AND invoice_id=? AND state='Review' LIMIT 1",
      [b, id],
      db,
    ))
  )
    await task(
      db,
      b,
      id,
      'Clarification',
      today(),
      'A partial receipt needs allocation against an existing promise.',
      'allocation:' + v.request_key,
    )
  if (full)
    await query(
      "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND invoice_id=? AND state='Pending'",
      [b, id],
      db,
    )
  else {
    const s = await settings(b, db)
    await reminder(db, b, id, shiftDate(today(), s.interval_days))
  }
  await activity(
    db,
    b,
    id,
    'verified_payment',
    'Seller verified INR ' +
      v.amount +
      (full ? ' and closed the invoice.' : '. Remaining balance recalculated.'),
  )
  return invoice(b, id, db)
}
