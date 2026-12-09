import test from 'node:test'
import assert from 'node:assert/strict'
import { demoProviderAccount, demoProviderPaymentId, demoExternalReference } from '../backend/demoIdentity.js'

test('demo workflow module loads and simulated provider identities are namespaced', async () => {
  const workflow = await import('../backend/demoWorkflow.js')
  assert.equal(typeof workflow.runDemoWorkflow, 'function')
  assert.equal(typeof workflow.simulateBuyerReply, 'function')
  assert.equal(demoProviderAccount(42), 'demo-sandbox-42')
  assert.equal(demoProviderPaymentId(42, 'payment-3'), 'demo-42-payment-3')
  assert.equal(demoExternalReference(42, 'payment-3'), 'DEMO-42-payment-3')
})
