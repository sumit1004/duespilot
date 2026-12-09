import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import pkg from 'whatsapp-web.js'
import { boundedLockKey, getWhatsAppLockName, env } from '../backend/db.js'
import {
  resolveIncomingSenderPhone,
  getAuthTimeoutMs,
  isAutoRestoreEnabled,
} from '../backend/workforce/whatsappWeb.js'
import { installFramenavigatedGuard, isRecoverableFrameError } from '../backend/workforce/whatsappCompat.js'
import { buildIntegrationDiagnostics } from '../scripts/diagnose-integrations.js'
import { assertSafeDevelopmentDatabase, waitForBackendReady } from '../scripts/dev.js'
import { parseCloudflaredUrl, waitForHealthCheck } from '../scripts/dev-attendance.js'
import {
  normalizeHttpsOrigin,
  applyAttendanceRuntimeIpc,
  refreshAttendanceRuntime,
  setAttendanceHealthProbeForTest,
  resetAttendanceRuntimeForTest,
} from '../backend/attendanceRuntime.js'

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

test('development startup refuses inherited QA databases unless explicitly allowed', () => {
  assert.throws(
    () => assertSafeDevelopmentDatabase({ dbName: 'duespilot_final_qa', nodeEnv: 'development' }),
    /Refusing normal development startup/i,
  )
  assert.deepEqual(
    assertSafeDevelopmentDatabase({ dbName: 'duespilot_final_qa', nodeEnv: 'test' }),
    { database: 'duespilot_final_qa', isolated: true },
  )
  assert.deepEqual(
    assertSafeDevelopmentDatabase({ dbName: 'duespilot', nodeEnv: 'development' }),
    { database: 'duespilot', isolated: false },
  )
  assert.deepEqual(
    assertSafeDevelopmentDatabase({ dbName: 'duespilot_final_qa', nodeEnv: 'development', allowIsolated: true }),
    { database: 'duespilot_final_qa', isolated: true },
  )
})

test('getAuthTimeoutMs honors defaults and valid WA_AUTH_TIMEOUT_MS overrides cleanly', () => {
  const saved = env.WA_AUTH_TIMEOUT_MS
  try {
    delete env.WA_AUTH_TIMEOUT_MS
    assert.equal(getAuthTimeoutMs(), 120000)
    env.WA_AUTH_TIMEOUT_MS = '90000'
    assert.equal(getAuthTimeoutMs(), 90000)
    env.WA_AUTH_TIMEOUT_MS = 'invalid'
    assert.equal(getAuthTimeoutMs(), 120000)
  } finally {
    if (saved === undefined) delete env.WA_AUTH_TIMEOUT_MS
    else env.WA_AUTH_TIMEOUT_MS = saved
  }
})

test('WA_AUTO_RESTORE=false preserves saved sessions for manual connection', () => {
  const saved = env.WA_AUTO_RESTORE
  try {
    env.WA_AUTO_RESTORE = 'false'
    assert.equal(isAutoRestoreEnabled(), false)
    env.WA_AUTO_RESTORE = 'true'
    assert.equal(isAutoRestoreEnabled(), true)
    delete env.WA_AUTO_RESTORE
    assert.equal(isAutoRestoreEnabled(), true)
  } finally {
    if (saved === undefined) delete env.WA_AUTO_RESTORE
    else env.WA_AUTO_RESTORE = saved
  }
})

test('integration diagnostics use db_name and never expose provider secrets', () => {
  const source = readFileSync(new URL('../scripts/diagnose-integrations.js', import.meta.url), 'utf8')
  assert.match(source, /SELECT DATABASE\(\) AS db_name/)
  assert.doesNotMatch(source, /SELECT DATABASE\(\) AS database\b/)
  const result = buildIntegrationDiagnostics({
    dbRow: { db_name: 'duespilot_final_qa' },
    workspaces: [{ id: 7, name: 'Owner workspace', demo: 0, mailbox: 'Owner@Example.test' }],
    envValues: {
      NODE_ENV: 'test',
      EMAIL_USER: 'owner@example.test',
      EMAIL_APP_PASSWORD: 'super-secret-app-password',
      LIVE_EMAIL_ENABLED: 'true',
    },
    razorpay: {
      keyId: 'rzp_test_secret-id',
      keySecret: 'super-secret-key',
      enabled: true,
      mode: 'test',
      workspaceId: 7,
    },
  })
  assert.equal(result.database.name, 'duespilot_final_qa')
  assert.equal(result.gmail.credentialsConfigured, true)
  assert.equal(result.workspaces[0].mailboxMatchesConfigured, true)
  assert.equal(result.workspaces[0].razorpayAuthorized, true)
  const output = JSON.stringify(result)
  assert.doesNotMatch(output, /super-secret|rzp_test_secret-id|owner@example\.test/i)
})

test('WhatsApp framenavigated adapter handles detached frames, stale pages, and concurrent reinjection', async () => {
  class FakePage {
    constructor({ detached = false, evaluateResult = false, evaluateError = null, injectDelayMs = 0 } = {}) {
      this.listeners = new Map()
      this.detached = detached
      this.evaluateResult = evaluateResult
      this.evaluateError = evaluateError
      this.injectDelayMs = injectDelayMs
      this.evaluateCalls = 0
      this.injectCalls = 0
    }

    on(name, handler) {
      this.listeners.set(name, handler)
    }

    async emitFrame(frame = {}) {
      return this.listeners.get('framenavigated')?.({
        isDetached: () => Boolean(frame.detached),
        parentFrame: () => frame.parentFrame || null,
        url: () => frame.url || 'https://web.whatsapp.com/',
      })
    }

    isClosed() {
      return this.detached
    }

    async evaluate() {
      this.evaluateCalls += 1
      if (this.evaluateError) throw this.evaluateError
      return this.evaluateResult
    }
  }

  class FakeClient extends EventEmitter {
    // The source markers intentionally model the upstream 1.34.8 method shape:
    // framenavigated -> this.pupPage.evaluate -> this.inject.
    _registerFramenavigatedHandler() {
      return ['framenavigated', this.pupPage.evaluate, this.inject]
    }

    async inject() {
      this.injectCalls += 1
    }
  }

  assert.throws(
    () => installFramenavigatedGuard(FakeClient, { version: '1.34.9' }),
    /Unsupported whatsapp-web\.js compatibility patch version/i,
  )
  installFramenavigatedGuard(FakeClient, { version: '1.34.8' })
  assert.equal(isRecoverableFrameError(new Error('Attempted to use detached Frame')), true)
  assert.equal(isRecoverableFrameError(new Error('ordinary provider error')), false)

  const page = new FakePage({ evaluateError: new Error('Attempted to use detached Frame') })
  const client = new FakeClient()
  const errors = []
  client.on('dp_frame_error', (error) => errors.push(error))
  client.pupPage = page
  client._dpDuesPilotActive = true
  client._registerFramenavigatedHandler()
  await page.emitFrame({ parentFrame: {} })
  assert.equal(page.evaluateCalls, 0)
  await page.emitFrame()
  assert.equal(page.evaluateCalls, 1)
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /detached Frame/i)

  const stalePage = new FakePage({ evaluateResult: false })
  const replacementPage = new FakePage({ evaluateResult: false })
  const staleClient = new FakeClient()
  staleClient.pupPage = stalePage
  staleClient._dpDuesPilotActive = true
  staleClient._registerFramenavigatedHandler()
  staleClient.pupPage = replacementPage
  await stalePage.emitFrame()
  assert.equal(stalePage.evaluateCalls, 0)

  const concurrentPage = new FakePage({ evaluateResult: false, injectDelayMs: 20 })
  const concurrentClient = new FakeClient()
  concurrentClient.pupPage = concurrentPage
  concurrentClient._dpDuesPilotActive = true
  concurrentClient.inject = async () => {
    concurrentPage.injectCalls += 1
    await new Promise((resolve) => setTimeout(resolve, concurrentPage.injectDelayMs))
  }
  concurrentClient._registerFramenavigatedHandler()
  await Promise.all([concurrentPage.emitFrame(), concurrentPage.emitFrame()])
  assert.equal(concurrentPage.injectCalls, 1)

  const { Client } = pkg
  const actualClient = Object.create(Client.prototype)
  actualClient._events = Object.create(null)
  actualClient._eventsCount = 0
  actualClient.emit = EventEmitter.prototype.emit
  actualClient.on = EventEmitter.prototype.on
  const actualPage = new FakePage({ evaluateError: new Error('Execution context was destroyed') })
  const actualErrors = []
  actualClient.pupPage = actualPage
  actualClient._dpDuesPilotActive = true
  actualClient._framenavigatedRegistered = false
  actualClient.on('dp_frame_error', (error) => actualErrors.push(error))
  actualClient._registerFramenavigatedHandler()
  await actualPage.emitFrame()
  assert.equal(actualPage.evaluateCalls, 1)
  assert.equal(actualErrors.length, 1)
})

test('parseCloudflaredUrl, waitForHealthCheck, and attendanceRuntime IPC/disconnect tracking work cleanly', async () => {
  const savedOrigin = env.ATTENDANCE_PUBLIC_ORIGIN
  try {
    assert.equal(parseCloudflaredUrl('Connecting to https://api.trycloudflare.com'), '')
    assert.equal(
      parseCloudflaredUrl('INF |  https://alpha-beta-123.trycloudflare.com  |'),
      'https://alpha-beta-123.trycloudflare.com',
    )
    assert.equal(parseCloudflaredUrl('no url here'), '')

    assert.equal(
      normalizeHttpsOrigin('https://example-abc.trycloudflare.com/health/attendance'),
      'https://example-abc.trycloudflare.com',
    )
    assert.equal(normalizeHttpsOrigin('http://insecure.local:5080'), '')

    let probeCalls = 0
    const healthy = await waitForHealthCheck({
      url: 'https://tunnel-1.trycloudflare.com/health/attendance',
      timeoutMs: 500,
      intervalMs: 10,
      probe: async () => (++probeCalls >= 3 ? { ok: true, error: '' } : { ok: false, error: 'DNS pending' }),
    })
    assert.equal(healthy, true)
    assert.equal(probeCalls, 3)

    resetAttendanceRuntimeForTest()
    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: 'https://live-tunnel-1.trycloudflare.com',
      gatewayHealthy: true,
      tunnelConnected: true,
      lastHealthyAt: '2026-12-08T10:00:00.000Z',
      lastError: '',
    })
    let st = await refreshAttendanceRuntime()
    assert.equal(st.mobileReady, true)
    assert.equal(st.tunnelStatus, 'connected')
    assert.equal(st.publicOrigin, 'https://live-tunnel-1.trycloudflare.com')

    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: 'https://live-tunnel-1.trycloudflare.com',
      gatewayHealthy: true,
      tunnelConnected: false,
      lastError: 'Tunnel disconnected',
    })
    st = await refreshAttendanceRuntime()
    assert.equal(st.mobileReady, false)
    assert.equal(st.tunnelStatus, 'disconnected')

    applyAttendanceRuntimeIpc({
      type: 'attendance_runtime',
      publicOrigin: '',
      gatewayHealthy: true,
      tunnelConnected: false,
      lastError: 'Exhausted retry limit',
    })
    st = await refreshAttendanceRuntime()
    assert.equal(st.publicOrigin, '')
    assert.equal(st.mobileReady, false)

    setAttendanceHealthProbeForTest(async () => ({ ok: true, error: '', checkedAt: new Date().toISOString() }))
    env.ATTENDANCE_PUBLIC_ORIGIN = 'https://attendance.company.example'
    resetAttendanceRuntimeForTest()
    setAttendanceHealthProbeForTest(async () => ({ ok: true, error: '', checkedAt: new Date().toISOString() }))
    st = await refreshAttendanceRuntime({ force: true })
    assert.equal(st.mode, 'static-https')
    assert.equal(st.tunnelStatus, 'not_required')
    assert.equal(st.mobileReady, true)
  } finally {
    resetAttendanceRuntimeForTest()
    if (savedOrigin === undefined) delete env.ATTENDANCE_PUBLIC_ORIGIN
    else env.ATTENDANCE_PUBLIC_ORIGIN = savedOrigin
  }
})
