import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyLegacyInvoiceEnvironment } from '../backend/scripts/init.js'

test('legacy invoice migration classifies verified synthetic test metadata only', () => {
  assert.equal(classifyLegacyInvoiceEnvironment({ paymentModes: ['test'] }), 'test')
  assert.equal(classifyLegacyInvoiceEnvironment({ linkModes: ['test'] }), 'test')
})

test('legacy invoice migration preserves verified live metadata', () => {
  assert.equal(classifyLegacyInvoiceEnvironment({ paymentModes: ['live'] }), 'live')
})

test('legacy invoice migration requires owner review for missing or mixed metadata', () => {
  assert.equal(classifyLegacyInvoiceEnvironment(), 'review')
  assert.equal(classifyLegacyInvoiceEnvironment({ paymentModes: ['test', 'live'] }), 'review')
  assert.equal(classifyLegacyInvoiceEnvironment({ linkModes: ['unknown'] }), 'review')
})
