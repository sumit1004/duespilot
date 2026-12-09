import { one, query, tx, requireThat, exclusive } from './db.js'
import { today, cents, decimal } from './domain.js'
import { recordVerifiedProviderPayment } from './ledger.js'
import { demoProviderAccount, demoProviderPaymentId, demoExternalReference } from './demoIdentity.js'

async function findScenarioInvoice(b) {
  const row = await one(
    `SELECT i.id,i.number,i.email,i.buyer_phone,i.buyer,i.outstanding
     FROM live_invoice_balances i
     WHERE i.business_id=? AND i.archived=0 AND i.outstanding>0 AND i.due<?
     ORDER BY (i.number='HD-INV-003') DESC,i.due ASC,i.id ASC LIMIT 1`,
    [b, today()],
  )
  requireThat(row, 404, 'The demo recovery scenario is unavailable. Reset Demo Mode and retry.')
  return row
}

async function simulateBuyerReplyUnlocked(b, eventKey = 'demo:reply') {
  const prior = await one('SELECT detail FROM ops_events WHERE business_id=? AND event_key=?', [b, eventKey])
  if (prior) return { summary: prior.detail, duplicate: true }
  const invoice = await findScenarioInvoice(b)
  const { persistIncoming } = await import('./mail.js')
  const { runAgent } = await import('./agent.js')
  const messageId = `demo-reply-${invoice.id}-${eventKey.replace(/[^a-z0-9]/gi, '-')}`
  let emailId = await tx((db) =>
    persistIncoming(db, b, invoice.id, {
      address: invoice.email,
      subject: `Re: ${invoice.number} — online payment`,
      body: 'Thanks. Please send the payment link so we can settle this invoice.',
      messageId,
      transport: 'Simulated',
      forceSkipAnalysis: false,
    }),
  )
  if (!emailId) {
    const existing = await one('SELECT id FROM emails WHERE business_id=? AND message_id=?', [b, messageId])
    requireThat(existing, 409, 'The simulated buyer reply could not be recovered.')
    const priorRun = await one('SELECT summary FROM agent_runs WHERE business_id=? AND email_id=?', [b, existing.id])
    if (priorRun) return { summary: priorRun.summary, duplicate: true, invoiceId: invoice.id, emailId: existing.id }
    emailId = existing.id
  }
  const run = await runAgent(b, invoice.id, 'Reply', emailId, false, null, true)
  const summary = `Simulated buyer reply processed by deterministic recovery logic: ${run.summary}`
  await query(
    'INSERT INTO ops_events(business_id,event_key,kind,detail) VALUES(?,?,?,?)',
    [b, eventKey, 'Demo buyer reply', summary],
  )
  return { summary, invoiceId: invoice.id, emailId, run }
}

export async function simulateBuyerReply(b, eventKey = 'demo:reply') {
  return exclusive(`duespilot:demo-reply:${b}:${eventKey}`, () => simulateBuyerReplyUnlocked(b, eventKey))
}

async function runDemoWorkflowUnlocked(b) {
  const prior = await one('SELECT detail FROM ops_events WHERE business_id=? AND event_key=\'demo:workflow\'', [b])
  if (prior) return { summary: prior.detail, duplicate: true }
  const invoice = await findScenarioInvoice(b)
  const { runAgent } = await import('./agent.js')
  const scheduled = await runAgent(b, invoice.id, 'Scheduled', null, false, null, true)
  const reply = await simulateBuyerReplyUnlocked(b, 'demo:workflow:reply')
  const providerAccountId = demoProviderAccount(b)
  const providerPaymentId = demoProviderPaymentId(b, `payment-${invoice.id}`)
  const externalRef = demoExternalReference(b, `payment-${invoice.id}`)
  const payment = await tx(async (db) => {
    const current = await one('SELECT outstanding FROM live_invoice_balances WHERE business_id=? AND id=? FOR UPDATE', [b, invoice.id], db)
    const paise = cents(current.outstanding) > 25000n ? 25000n : cents(current.outstanding)
    const amount = decimal(paise)
    const recorded = await recordVerifiedProviderPayment(db, b, invoice.id, {
      amount,
      paid_on: today(),
      method: 'Demo provider event',
      reference: externalRef,
      provider_payment_id: providerPaymentId,
      provider_account_id: providerAccountId,
      provider_mode: 'demo',
      is_test: true,
      verification_source: 'Demo simulation',
      verified_at: new Date(),
      request_key: `demo-payment-${b}-${invoice.id}`,
      currency: 'INR',
    })
    const reconciliation = await query(
      `INSERT INTO payment_reconciliations(business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
       provider_payment_id,external_ref,amount,status,summary,details,resolved_at)
       VALUES(?,?,?,'Payment','demo',?,'demo',?,?,?,'Reconciled',?,?,UTC_TIMESTAMP())`,
      [b, invoice.id, recorded.paymentId, providerAccountId, providerPaymentId, externalRef, amount, 'Controlled demo provider event; no external gateway was contacted.', JSON.stringify({ demo: true })],
      db,
    )
    return { ...recorded, reconciliationId: reconciliation.insertId, amount }
  })
  const acknowledgement = await runAgent(b, invoice.id, 'PaymentReceived', null, false, {
    reconciliationId: payment.reconciliationId,
    amount: payment.amount,
    method: 'Demo provider event',
  }, true)
  const summary = `Recovery demo complete: overdue invoice ${invoice.number} evaluated, buyer reply processed, simulated INR ${payment.amount} payment reconciled, and the next acknowledgement state is ${acknowledgement.summary}.`
  await query('INSERT INTO ops_events(business_id,event_key,kind,detail) VALUES(?,?,?,?)', [b, 'demo:workflow', 'Demo recovery workflow', summary])
  return { summary, invoiceId: invoice.id, scheduled, reply, payment, acknowledgement }
}

export async function runDemoWorkflow(b) {
  return exclusive(`duespilot:demo-workflow:${b}`, () => runDemoWorkflowUnlocked(b))
}
