import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProviderAccount, demoProviderPaymentId, demoExternalReference } from '../backend/demoIdentity.js'
import { classifyDeterministicAction } from '../backend/agent.js'

function replyIntent(message, hasOriginal = true) {
  const invoice = {
    business_id: 42,
    outstanding: '100.00',
    overdue: 10,
    emails: [{ id: 7, direction: 'Incoming', body: message, normalized_body: message, analysis: 'Pending', headers_json: null, address: 'buyer@example.invalid', subject: 'Re: invoice' }],
    documents: hasOriginal ? [{ kind: 'Original' }] : [],
  }
  return classifyDeterministicAction(invoice, { active: true }, 'Reply', 7, true)?.intent || null
}

test('demo workflow module loads and simulated provider identities are namespaced', async () => {
  const workflow = await import('../backend/demoWorkflow.js')
  assert.equal(typeof workflow.runDemoWorkflow, 'function')
  assert.equal(typeof workflow.simulateBuyerReply, 'function')
  assert.equal(demoProviderAccount(42), 'demo-sandbox-42')
  assert.equal(demoProviderPaymentId(42, 'payment-3'), 'demo-42-payment-3')
  assert.equal(demoExternalReference(42, 'payment-3'), 'DEMO-42-payment-3')
})

test('payment-link and invoice intents do not overlap on contextual invoice language', () => {
  assert.equal(replyIntent('Please send me the payment link.'), 'payment_link_share')
  assert.equal(replyIntent('Please send the payment link so we can settle this invoice.'), 'payment_link_share')
  assert.equal(replyIntent('Please resend the original invoice PDF.'), 'invoice_resend')
  assert.equal(replyIntent('Send me both the invoice PDF and the payment link.'), null)
  assert.equal(replyIntent('Do not send me a payment link.'), null)
  assert.equal(replyIntent('I already paid this invoice.'), null)
  assert.equal(replyIntent('The invoice amount is incorrect.'), null)
})
