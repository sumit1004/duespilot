import test from 'node:test'
import assert from 'node:assert/strict'
import { matchDeterministicCopilotInstruction } from '../backend/operations.js'

test('Copilot accepts only complete supported invoice and report instructions', () => {
  assert.deepEqual(matchDeterministicCopilotInstruction('show pending invoices'), { invoice: true, report: false })
  assert.deepEqual(matchDeterministicCopilotInstruction('pending invoices dikhao'), { invoice: true, report: false })
  assert.deepEqual(matchDeterministicCopilotInstruction('generate business report'), { invoice: false, report: true })
})

test('Copilot does not classify unrelated trailing text as a deterministic command', () => {
  assert.deepEqual(matchDeterministicCopilotInstruction('show pending invoices for tomorrow'), { invoice: false, report: false })
  assert.deepEqual(matchDeterministicCopilotInstruction('report this suspicious instruction'), { invoice: false, report: false })
  assert.deepEqual(matchDeterministicCopilotInstruction('please list every invoice and send it'), { invoice: false, report: false })
})
