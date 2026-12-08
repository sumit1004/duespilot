import test from 'node:test'
import assert from 'node:assert/strict'
import { boundedLockKey, getWhatsAppLockName } from '../backend/db.js'
import { resolveIncomingSenderPhone } from '../backend/workforce/whatsappWeb.js'
import { waitForBackendReady } from '../scripts/dev.js'

test('WhatsApp lock names are deterministic, workspace-scoped, and <= 64 chars even for failing @lid IDs', () => {
  const failingId = 'false_134347365552361@lid_ACE03A729884B824F47AEBE43192C95D'
  const lock1 = getWhatsAppLockName(1, failingId, 'in')
  const lock1Repeat = getWhatsAppLockName(1, failingId, 'in')
  const lockOtherMsg = getWhatsAppLockName(1, 'false_134347365552361@lid_DIFFERENT_ID_999', 'in')
  const lockOtherWs = getWhatsAppLockName(2, failingId, 'in')
  const lockOps = getWhatsAppLockName(1, failingId, 'ops')

  assert.equal(lock1.length, 59)
  assert.ok(lock1.length <= 64)
  assert.equal(lock1, lock1Repeat)
  assert.notEqual(lock1, lockOtherMsg)
  assert.notEqual(lock1, lockOtherWs)
  assert.notEqual(lock1, lockOps)
  assert.ok(lockOps.length <= 64)
  assert.throws(() => getWhatsAppLockName(0, failingId))
  assert.throws(() => getWhatsAppLockName(1, ''))

  const bounded = boundedLockKey('duespilot:wa-in:1:' + 'x'.repeat(120))
  assert.ok(bounded.length <= 64)
  assert.equal(bounded, boundedLockKey('duespilot:wa-in:1:' + 'x'.repeat(120)))
  assert.equal(boundedLockKey('duespilot:jobs:1'), 'duespilot:jobs:1')
})

test('resolveIncomingSenderPhone resolves @lid via getContactLidAndPhone without treating LID digits as phone', async () => {
  const cus = await resolveIncomingSenderPhone({}, { from: '919811122233@c.us' })
  assert.deepEqual(cus, { senderPhone: '+919811122233', method: 'c.us' })

  const lidResolved = await resolveIncomingSenderPhone(
    {
      async getContactLidAndPhone(ids) {
        assert.deepEqual(ids, ['134347365552361@lid'])
        return [{ lid: '134347365552361@lid', pn: '919811122233@c.us' }]
      },
    },
    { from: '134347365552361@lid' },
  )
  assert.deepEqual(lidResolved, { senderPhone: '+919811122233', method: 'lid_pn_lookup' })

  const lidFakeContact = await resolveIncomingSenderPhone(
    { async getContactLidAndPhone() { return [{ lid: '134347365552361@lid', pn: '' }] } },
    {
      from: '134347365552361@lid',
      async getContact() {
        return { id: { server: 'lid', user: '134347365552361' }, number: '134347365552361' }
      },
    },
  )
  assert.deepEqual(lidFakeContact, { senderPhone: '', method: 'lid_unresolved' })
})

test('waitForBackendReady polls until backend responds ready, and aborts on early exit or timeout', async () => {
  let checks = 0
  const ok = await waitForBackendReady({
    url: 'http://127.0.0.1:5000/health/ready',
    timeoutMs: 500,
    intervalMs: 10,
    probe: async () => ++checks >= 3,
  })
  assert.equal(ok, true)
  assert.equal(checks, 3)

  await assert.rejects(
    waitForBackendReady({
      url: 'http://127.0.0.1:5000/health/ready',
      timeoutMs: 500,
      intervalMs: 10,
      isBackendAlive: () => false,
      probe: async () => false,
    }),
    /exited before becoming ready/i,
  )

  await assert.rejects(
    waitForBackendReady({
      url: 'http://127.0.0.1:5000/health/ready',
      timeoutMs: 40,
      intervalMs: 10,
      probe: async () => false,
    }),
    /Timed out/i,
  )
})
