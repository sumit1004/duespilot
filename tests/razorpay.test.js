import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { env } from '../backend/db.js'
import {
  toPaise,
  paiseToDecimal,
  verifyWebhookSignature,
  verifyCallbackSignature,
  readRazorpayConfig,
  assertConfiguredAndReady,
  sanitizeError,
  isWorkspaceAuthorized,
  maskKeyId,
  issueReceiptToken,
  verifyReceiptToken,
} from '../backend/razorpay.js'

test('toPaise and paiseToDecimal handle exact INR paise without float drift', () => {
  assert.equal(toPaise('0.01'), 1)
  assert.equal(toPaise('65000.00'), 6500000)
  assert.equal(toPaise('199.99'), 19999)
  assert.equal(paiseToDecimal(1), '0.01')
  assert.equal(paiseToDecimal(6500000), '65000.00')
  assert.throws(() => toPaise('10.123'))
  assert.throws(() => toPaise('-50.00'))
  assert.throws(() => toPaise('abc'))
})

test('verifyWebhookSignature uses exact raw bytes and constant-time comparison', () => {
  const secret = 'whsec_test_secret_12345'
  const raw = Buffer.from('{"event":"payment.captured","amount":10000}', 'utf8')
  const validSig = createHmac('sha256', secret).update(raw).digest('hex')

  assert.equal(verifyWebhookSignature(raw, validSig, secret), true)
  assert.equal(verifyWebhookSignature(raw, validSig.toUpperCase(), secret), true)
  assert.equal(
    verifyWebhookSignature(Buffer.from('{"event":"payment.captured","amount":10001}'), validSig, secret),
    false,
  )
  assert.equal(verifyWebhookSignature(raw, 'bad_signature', secret), false)
  assert.equal(verifyWebhookSignature(raw, validSig, ''), false)
  assert.equal(verifyWebhookSignature(Buffer.alloc(0), validSig, secret), false)
})

test('verifyCallbackSignature validates Razorpay Payment Link callback payload with key_secret', () => {
  const keySecret = 'rzp_secret_key_999'
  const fields = {
    razorpay_payment_link_id: 'plink_12345',
    razorpay_payment_link_reference_id: 'DP_1_9_abc',
    razorpay_payment_link_status: 'paid',
    razorpay_payment_id: 'pay_67890',
  }
  const signedPayload = `${fields.razorpay_payment_link_id}|${fields.razorpay_payment_link_reference_id}|${fields.razorpay_payment_link_status}|${fields.razorpay_payment_id}`
  const sig = createHmac('sha256', keySecret).update(signedPayload).digest('hex')

  assert.equal(verifyCallbackSignature({ ...fields, razorpay_signature: sig }, keySecret), true)
  assert.equal(
    verifyCallbackSignature({ ...fields, razorpay_payment_id: 'pay_tampered', razorpay_signature: sig }, keySecret),
    false,
  )
  assert.equal(verifyCallbackSignature({ ...fields, razorpay_signature: '00'.repeat(32) }, keySecret), false)
})

test('readRazorpayConfig enforces mode/key consistency and supports webhook-free local polling', () => {
  const snapshot = {
    RAZORPAY_ENABLED: env.RAZORPAY_ENABLED,
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_ENABLED: env.RAZORPAY_WEBHOOK_ENABLED,
    RAZORPAY_WEBHOOK_SECRET: env.RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_POLLING_ENABLED: env.RAZORPAY_POLLING_ENABLED,
    RAZORPAY_EXPECTED_ACCOUNT_ID: env.RAZORPAY_EXPECTED_ACCOUNT_ID,
    RAZORPAY_MODE: env.RAZORPAY_MODE,
    RAZORPAY_WORKSPACE_ID: env.RAZORPAY_WORKSPACE_ID,
  }
  try {
    env.RAZORPAY_ENABLED = 'true'
    env.RAZORPAY_MODE = 'live'
    env.RAZORPAY_KEY_ID = 'rzp_test_1234567890abcd'
    env.RAZORPAY_KEY_SECRET = 'top_secret_value_abc'
    env.RAZORPAY_WEBHOOK_ENABLED = 'false'
    env.RAZORPAY_WEBHOOK_SECRET = ''
    env.RAZORPAY_POLLING_ENABLED = 'true'
    env.RAZORPAY_EXPECTED_ACCOUNT_ID = 'acc_xxxxxxxxxxxxxx'
    env.RAZORPAY_WORKSPACE_ID = '1'

    const cfg = readRazorpayConfig()
    assert.equal(cfg.modeMismatch, true)
    assert.equal(cfg.webhookEnabled, false)
    assert.equal(cfg.pollingEnabled, true)
    assert.equal(cfg.expectedAccountId, '')
    assert.throws(() => assertConfiguredAndReady(cfg), /does not match/i)
    assert.equal(isWorkspaceAuthorized(1, cfg), true)
    assert.equal(isWorkspaceAuthorized(2, cfg), false)
    assert.equal(maskKeyId(cfg.keyId).includes('••••'), true)

    env.RAZORPAY_MODE = 'test'
    const testCfg = readRazorpayConfig()
    assert.equal(testCfg.modeMismatch, false)
    assert.doesNotThrow(() => assertConfiguredAndReady(testCfg))

    const scrubbed = sanitizeError(
      new Error('Auth failed for key top_secret_value_abc and Basic c3VwZXI='),
      testCfg,
    )
    assert.equal(scrubbed.includes('top_secret_value_abc'), false)
    assert.equal(scrubbed.includes('Basic [redacted]'), true)

    const prevSec = env.SESSION_SECRET
    try {
      env.SESSION_SECRET = 'test_session_secret_at_least_32_characters_long_xyz'
      const tok = issueReceiptToken(
        { b: 1, invId: 12, linkId: 'plink_abc', payId: 'pay_xyz', mode: 'test', exp: Date.now() + 60000 },
        testCfg,
      )
      const parsed = verifyReceiptToken(tok, testCfg)
      assert.equal(parsed?.invId, 12)
      assert.equal(parsed?.payId, 'pay_xyz')
      assert.equal(verifyReceiptToken(tok + 'tamper', testCfg), null)
      const expired = issueReceiptToken(
        { b: 1, invId: 12, linkId: 'plink_abc', payId: 'pay_xyz', mode: 'test', exp: Date.now() - 1000 },
        testCfg,
      )
      assert.equal(verifyReceiptToken(expired, testCfg), null)
    } finally {
      env.SESSION_SECRET = prevSec
    }
  } finally {
    Object.assign(env, snapshot)
  }
})
