import { query, one, requireThat, activity, env } from './db.js'
import { describe, today, shiftDate, cents, decimal, invoiceSchema } from './domain.js'
import { getEffectiveRecoveryMode } from './policy.js'
const select = `SELECT v.*,
 (SELECT COUNT(*) FROM approvals a WHERE a.invoice_id=v.id AND a.state IN ('Pending','Sending','Uncertain') AND NOT EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id)) pending,
 (SELECT COUNT(*) FROM approvals a WHERE a.invoice_id=v.id AND a.kind='Reminder' AND (a.state='Accepted' OR EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id AND r.outcome='Found in Sent'))) sent,
 (SELECT MAX(DATE(DATE_ADD(a.updated_at,INTERVAL 330 MINUTE))) FROM approvals a WHERE a.invoice_id=v.id AND a.kind='Reminder' AND (a.state='Accepted' OR EXISTS(SELECT 1 FROM email_reconciliations r WHERE r.approval_id=a.id AND r.outcome='Found in Sent'))) last_sent,
 EXISTS(SELECT 1 FROM emails e WHERE e.invoice_id=v.id AND e.analysis='Pending') unread_reply,
 EXISTS(SELECT 1 FROM payment_commitments c WHERE c.invoice_id=v.id AND c.state='Promised') promised,
 EXISTS(SELECT 1 FROM payment_commitments c WHERE c.invoice_id=v.id AND c.state='Missed') missed,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Dispute') disputed,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Verification') verifying,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Clarification') clarify,
 EXISTS(SELECT 1 FROM followup_tasks t WHERE t.invoice_id=v.id AND t.state='Pending' AND t.kind='Payment Review') payment_review
 FROM live_invoice_balances v WHERE v.business_id=?`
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
    'payment_links',
    'payment_reconciliations',
    'payment_commitments',
    'followup_tasks',
    'approvals',
    'agent_actions',
    'agent_runs',
    'ai_jobs',
    'documents',
  ]) {
    const columns =
      table === 'documents'
        ? 'id,name,kind,mime,created_at'
        : table === 'agent_actions'
          ? 'id,run_id,tool,summary,created_at'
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
  const s = await settings(b, db)
  i.effective_recovery_mode = getEffectiveRecoveryMode(s, i)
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
  let effectiveIsTest = false
  if (v.is_test !== undefined) {
    effectiveIsTest = Boolean(v.is_test)
  } else {
    const rzpMode = String(env.RAZORPAY_MODE || 'live').trim().toLowerCase()
    const rzpEnabled = String(env.RAZORPAY_ENABLED || '').toLowerCase() === 'true'
    const rzpWsId = Math.max(1, Number(env.RAZORPAY_WORKSPACE_ID || 1))
    if (rzpEnabled && rzpMode === 'test' && Number(b) === rzpWsId) {
      const ps = await one(
        'SELECT default_invoice_environment FROM payment_settings WHERE business_id=?',
        [b],
        db,
      ).catch(() => null)
      effectiveIsTest = ps?.default_invoice_environment === 'test'
    }
  }
  const buyer = await query(
    'INSERT INTO buyers(business_id,name,email,phone,whatsapp_consent,preferred_channel) VALUES(?,?,?,?,?,?)',
    [b, v.buyer, v.email, v.phone || null, v.whatsapp_consent ? 1 : 0, v.preferred_channel],
    db,
  )
  const { insertId: id } = await query(
    'INSERT INTO invoices(business_id,buyer_id,number,issued,due,total,opening_paid,notes,is_test) VALUES(?,?,?,?,?,?,?,?,?)',
    [b, buyer.insertId, v.number, v.issued, v.due, v.total, v.opening_paid, v.notes, effectiveIsTest ? 1 : 0],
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
  if (v.reference) {
    const providerDup = await one(
      'SELECT id FROM payments WHERE business_id=? AND invoice_id=? AND (reference=? OR provider_payment_id=?) LIMIT 1',
      [b, id, v.reference, v.reference],
      db,
    )
    requireThat(!providerDup, 409, 'A payment with this reference is already recorded.')
  }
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
    'INSERT INTO payments(business_id,invoice_id,amount,paid_on,method,is_test,reference,request_key,document_id) VALUES(?,?,?,?,?,?,?,?,?)',
    [b, id, v.amount, v.paid_on, v.method, i.is_test ? 1 : 0, v.reference || null, v.request_key, doc],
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
    await reminder(db, b, id, shiftDate(today(), Number(s?.interval_days || 7)))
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

async function applyPostPaymentReconciliation(db, b, id, amount, outstanding, requestKey, label) {
  const full = cents(amount) === cents(outstanding)
  await cancelDrafts(db, b, id)
  const promises = await query(
    "SELECT id,amount FROM payment_commitments WHERE business_id=? AND invoice_id=? AND state IN ('Promised','Missed','Review')",
    [b, id],
    db,
  )
  const settled = full || (promises.length === 1 && cents(promises[0].amount) === cents(amount))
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
  ) {
    await task(
      db,
      b,
      id,
      'Clarification',
      today(),
      'A partial receipt needs allocation against an existing promise.',
      'allocation:' + requestKey,
    )
  }
  if (full) {
    await query(
      "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND invoice_id=? AND state='Pending' AND kind<>'Dispute'",
      [b, id],
      db,
    )
  } else {
    const s = await settings(b, db)
    await reminder(db, b, id, shiftDate(today(), Number(s?.interval_days || 7)))
  }
  await activity(
    db,
    b,
    id,
    'verified_payment',
    `${label} INR ${amount}` + (full ? ' and closed the invoice.' : '. Remaining balance recalculated.'),
  )
  return full
}

export async function recordVerifiedProviderPayment(db, b, id, v) {
  const i = await invoice(b, id, db, true)
  requireThat(!i.archived, 409, 'Invoice is archived.')
  requireThat(
    cents(v.amount) > 0n && cents(v.amount) <= cents(i.outstanding),
    409,
    'Verified payment exceeds remaining balance or is zero.',
  )
  const insertRes = await query(
    `INSERT INTO payments(
      business_id,invoice_id,amount,currency,paid_on,method,payment_source,status,
      reference,provider_payment_id,provider_payment_link_id,provider_order_id,
      provider_account_id,provider_mode,is_test,verification_source,verified_at,request_key
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      b,
      id,
      v.amount,
      v.currency || 'INR',
      v.paid_on,
      v.method,
      v.payment_source || 'Razorpay',
      'Verified',
      v.reference || v.provider_payment_id,
      v.provider_payment_id,
      v.provider_payment_link_id || null,
      v.provider_order_id || null,
      v.provider_account_id,
      v.provider_mode,
      v.is_test ? 1 : 0,
      v.verification_source || 'Razorpay Poll',
      v.verified_at,
      v.request_key,
    ],
    db,
  )
  const modeTag = v.is_test || v.provider_mode === 'test' ? ' [Razorpay Test Mode]' : ''
  const full = await applyPostPaymentReconciliation(
    db,
    b,
    id,
    v.amount,
    i.outstanding,
    v.request_key,
    `Razorpay verified (${v.verification_source})${modeTag}`,
  )
  const updated = await invoice(b, id, db)
  return { paymentId: insertRes.insertId, full, invoice: updated }
}

export async function recordPaymentOverpaymentReview(db, b, id, info) {
  await query(
    `INSERT INTO payment_reconciliations(
      business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
      provider_payment_id,external_ref,amount,excess_amount,status,summary,details
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE summary=VALUES(summary)`,
    [
      b,
      id,
      info.paymentId || null,
      'Overpayment',
      'razorpay',
      info.providerAccountId,
      info.providerMode,
      info.providerPaymentId,
      info.providerPaymentId,
      info.creditedAmount,
      info.excessAmount,
      'NeedsReview',
      info.summary.slice(0, 250),
      JSON.stringify(info.details || {}),
    ],
    db,
  )
  await task(
    db,
    b,
    id,
    'Payment Review',
    today(),
    info.summary.slice(0, 950),
    'overpayment:' + info.providerPaymentId,
  )
  await cancelDrafts(db, b, id)
  await activity(db, b, id, 'payment_overpayment', info.summary)
}

export async function recordPaymentFailedAttempt(db, b, id, info) {
  const res = await query(
    `INSERT IGNORE INTO payment_reconciliations(
      business_id,invoice_id,event_kind,provider,provider_account_id,provider_mode,
      provider_payment_id,external_ref,amount,status,summary,details,resolved_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
    [
      b,
      id,
      'FailedAttempt',
      'razorpay',
      info.providerAccountId,
      info.providerMode,
      info.providerPaymentId,
      info.providerPaymentId,
      info.amount,
      'Recorded',
      `Failed Razorpay attempt ${info.providerPaymentId} (${info.amount} INR): ${info.reason}`.slice(
        0,
        250,
      ),
      JSON.stringify({ reason: info.reason, verificationSource: info.verificationSource }),
    ],
    db,
  )
  if (res.affectedRows > 0) {
    await activity(
      db,
      b,
      id,
      'payment_failed',
      `Razorpay payment ${info.providerPaymentId} failed (${info.reason}). Balance unchanged.`,
    )
  }
}

export async function recordProviderRefundReversal(db, b, id, info) {
  await invoice(b, id, db, true)
  const payRow = await one(
    'SELECT id,amount,status FROM payments WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=?',
    [b, id, info.providerAccountId, info.providerMode, info.providerPaymentId],
    db,
  )
  const prevReversed = await one(
    "SELECT COALESCE(SUM(balance_adjustment),0.00) total FROM payment_reconciliations WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=? AND event_kind IN ('Refund','ChargebackLost') AND status='Reconciled'",
    [b, id, info.providerAccountId, info.providerMode, info.providerPaymentId],
    db,
  )
  const requestedPaise = cents(info.refundAmount)
  const diffPaise = payRow
    ? cents(payRow.amount) - cents(prevReversed?.total || '0.00')
    : 0n
  const maxRemainingPaise = diffPaise > 0n ? diffPaise : 0n
  const adjustPaise = requestedPaise > maxRemainingPaise ? maxRemainingPaise : requestedPaise
  const adjustDecimal = decimal(adjustPaise)

  await query(
    `INSERT INTO payment_reconciliations(
      business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
      provider_payment_id,provider_refund_id,external_ref,amount,balance_adjustment,status,summary,details,resolved_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
    [
      b,
      id,
      payRow?.id || null,
      'Refund',
      'razorpay',
      info.providerAccountId,
      info.providerMode,
      info.providerPaymentId,
      info.providerRefundId,
      info.providerRefundId,
      info.refundAmount,
      adjustDecimal,
      'Reconciled',
      `Verified refund ${info.providerRefundId} (${info.refundAmount} INR) on payment ${info.providerPaymentId}.`.slice(
        0,
        250,
      ),
      JSON.stringify({ verificationSource: info.verificationSource }),
    ],
    db,
  )
  if (payRow) {
    const newTotalReversed = cents(prevReversed?.total || '0.00') + adjustPaise
    const newPayStatus = newTotalReversed >= cents(payRow.amount) ? 'Refunded' : 'Partially Refunded'
    await query('UPDATE payments SET status=? WHERE id=?', [newPayStatus, payRow.id], db)
  }
  await query(
    "UPDATE approvals SET state='Cancelled',version=version+1 WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' AND state='Pending'",
    [b, id],
    db,
  )
  await task(
    db,
    b,
    id,
    'Payment Review',
    today(),
    `Razorpay refund ${info.providerRefundId} of INR ${info.refundAmount} processed on ${info.providerPaymentId}. Outstanding balance updated.`,
    'refund:' + info.providerRefundId,
  )
  await activity(
    db,
    b,
    id,
    'payment_refund',
    `Processed Razorpay refund ${info.providerRefundId} (INR ${info.refundAmount}); original payment preserved and balance adjusted.`,
  )
  return { applied: true, adjusted: adjustDecimal, invoice: await invoice(b, id, db) }
}

export async function recordProviderDisputeUpdate(db, b, id, info) {
  await invoice(b, id, db, true)
  const dId = info.dispute.id
  const payId = info.dispute.payment_id || null
  const payRow = payId
    ? await one(
        'SELECT id,amount FROM payments WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=?',
        [b, id, info.providerAccountId, info.providerMode, payId],
        db,
      )
    : null
  const ev = info.eventType || ''
  const won = ev === 'payment.dispute.won' || info.dispute.status === 'won'
  const lost = ev === 'payment.dispute.lost' || info.dispute.status === 'lost'

  if (won) {
    await query(
      "UPDATE payment_reconciliations SET status='Won',resolved_at=UTC_TIMESTAMP(),summary=? WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='Dispute' AND external_ref=?",
      [`Dispute ${dId} won in merchant favor.`, info.providerAccountId, info.providerMode, dId],
      db,
    )
    await query(
      "UPDATE followup_tasks SET state='Completed' WHERE business_id=? AND invoice_id=? AND task_key=?",
      [b, id, 'rzp_dispute:' + dId],
      db,
    )
    if (payRow) {
      await query("UPDATE payments SET status='Verified' WHERE id=? AND status='Disputed'", [payRow.id], db)
    }
    await activity(db, b, id, 'payment_dispute', `Razorpay dispute ${dId} resolved as won.`)
    return { status: 'Won' }
  }

  if (lost) {
    const prevReversed = payRow
      ? await one(
          "SELECT COALESCE(SUM(balance_adjustment),0.00) total FROM payment_reconciliations WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=? AND event_kind IN ('Refund','ChargebackLost') AND status='Reconciled'",
          [b, id, info.providerAccountId, info.providerMode, payId],
          db,
        )
      : { total: '0.00' }
    const diffRemaining = payRow
      ? cents(payRow.amount) - cents(prevReversed?.total || '0.00')
      : 0n
    const maxRemaining = diffRemaining > 0n ? diffRemaining : 0n
    const adjustPaise = cents(info.amountDecimal) > maxRemaining ? maxRemaining : cents(info.amountDecimal)
    const adjustDecimal = decimal(adjustPaise)

    await query(
      `INSERT IGNORE INTO payment_reconciliations(
        business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
        provider_payment_id,provider_dispute_id,external_ref,amount,balance_adjustment,status,summary,details,resolved_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
      [
        b,
        id,
        payRow?.id || null,
        'ChargebackLost',
        'razorpay',
        info.providerAccountId,
        info.providerMode,
        payId,
        dId,
        dId,
        info.amountDecimal,
        adjustDecimal,
        'Reconciled',
        `Chargeback dispute ${dId} lost (${info.amountDecimal} INR). Balance adjusted.`,
        JSON.stringify({ verificationSource: info.verificationSource }),
      ],
      db,
    )
    await query(
      "UPDATE payment_reconciliations SET status='Lost',resolved_at=UTC_TIMESTAMP() WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='Dispute' AND external_ref=?",
      [info.providerAccountId, info.providerMode, dId],
      db,
    )
    if (payRow) {
      await query("UPDATE payments SET status='Reversed' WHERE id=?", [payRow.id], db)
    }
    await query(
      "UPDATE approvals SET state='Cancelled',version=version+1 WHERE business_id=? AND invoice_id=? AND kind='Acknowledgement' AND state='Pending'",
      [b, id],
      db,
    )
    await task(
      db,
      b,
      id,
      'Payment Review',
      today(),
      `Chargeback ${dId} (INR ${info.amountDecimal}) lost. Outstanding balance restored for recovery review.`,
      'chargeback_lost:' + dId,
    )
    await activity(db, b, id, 'payment_dispute', `Razorpay chargeback ${dId} lost (INR ${info.amountDecimal}).`)
    return { status: 'Lost' }
  }

  await query(
    `INSERT INTO payment_reconciliations(
      business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
      provider_payment_id,provider_dispute_id,external_ref,amount,status,summary,details
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE status=VALUES(status),summary=VALUES(summary)`,
    [
      b,
      id,
      payRow?.id || null,
      'Dispute',
      'razorpay',
      info.providerAccountId,
      info.providerMode,
      payId,
      dId,
      dId,
      info.amountDecimal,
      'NeedsReview',
      `Razorpay payment dispute ${dId} (${info.dispute.reason_code || info.dispute.phase || ev}).`,
      JSON.stringify({ phase: info.dispute.phase, status: info.dispute.status, ev }),
    ],
    db,
  )
  if (payRow) await query("UPDATE payments SET status='Disputed' WHERE id=?", [payRow.id], db)
  await cancelDrafts(db, b, id)
  await task(
    db,
    b,
    id,
    'Dispute',
    today(),
    `Razorpay payment dispute ${dId} (${info.amountDecimal} INR) requires owner review.`,
    'rzp_dispute:' + dId,
  )
  await activity(
    db,
    b,
    id,
    'payment_dispute',
    `Razorpay dispute ${dId} opened (${info.amountDecimal} INR); reminders paused until resolved.`,
  )
  return { status: 'NeedsReview' }
}
