import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import Razorpay from 'razorpay'
import { query, one, tx, exclusive, activity, env, fail, requireThat } from './db.js'
import { today } from './domain.js'
import {
  invoice as loadInvoice,
  recordVerifiedProviderPayment,
  recordProviderRefundReversal,
  recordProviderDisputeUpdate,
  recordPaymentOverpaymentReview,
  recordPaymentFailedAttempt,
} from './ledger.js'

let clientFactory = null
let settlementListener = null
const pollingWorkerState = {
  running: false,
  activePoll: false,
  startedAt: null,
  lastTickAt: null,
  lastSuccessAt: null,
  nextTickAt: null,
  lastError: '',
}

export function setRazorpayClientFactory(fn) {
  clientFactory = fn || null
}

export function registerSettlementListener(fn) {
  settlementListener = typeof fn === 'function' ? fn : null
}

export function updatePollingWorkerState(patch = {}) {
  Object.assign(pollingWorkerState, patch)
}

export function getPollingWorkerState() {
  return { ...pollingWorkerState }
}

export function readRazorpayConfig() {
  const enabled = String(env.RAZORPAY_ENABLED || '').toLowerCase() === 'true'
  const keyId = String(env.RAZORPAY_KEY_ID || '').trim()
  const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim()
  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || '').trim()
  const rawMode = String(env.RAZORPAY_MODE || 'live')
    .trim()
    .toLowerCase()
  const mode = rawMode === 'test' ? 'test' : rawMode === 'live' ? 'live' : rawMode
  const workspaceId = Math.max(1, Number(env.RAZORPAY_WORKSPACE_ID || 1))
  const rawExpectedAccount = String(env.RAZORPAY_EXPECTED_ACCOUNT_ID || '').trim()
  const expectedAccountId = /^acc_x+$/i.test(rawExpectedAccount) ? '' : rawExpectedAccount
  const webhookEnabled =
    env.RAZORPAY_WEBHOOK_ENABLED === 'true' ||
    (env.RAZORPAY_WEBHOOK_ENABLED === undefined && Boolean(webhookSecret))
  const pollingEnabled = String(env.RAZORPAY_POLLING_ENABLED ?? 'true').toLowerCase() !== 'false'
  const publicBaseUrl = String(env.PUBLIC_BASE_URL || '')
    .trim()
    .replace(/\/+$/, '')
  const defaultExpiryDays = clampInt(env.RAZORPAY_LINK_EXPIRY_DAYS, 7, 1, 90)
  const defaultAllowPartial =
    String(env.RAZORPAY_ALLOW_PARTIAL_PAYMENTS ?? 'true').toLowerCase() !== 'false'
  const reconcileIntervalSeconds = clampInt(
    env.RAZORPAY_RECONCILIATION_INTERVAL_SECONDS,
    mode === 'test' ? 15 : 60,
    10,
    3600,
  )
  const keyMode = keyId.startsWith('rzp_live_')
    ? 'live'
    : keyId.startsWith('rzp_test_')
      ? 'test'
      : keyId
        ? 'invalid'
        : ''
  const validMode = mode === 'live' || mode === 'test'
  const modeMismatch = Boolean(keyMode && keyMode !== 'invalid' && validMode && keyMode !== mode)
  const providerAccountId = expectedAccountId || keyId || 'unconfigured'
  return {
    enabled,
    keyId,
    keySecret,
    webhookSecret,
    webhookEnabled,
    pollingEnabled,
    mode,
    validMode,
    keyMode,
    modeMismatch,
    workspaceId,
    expectedAccountId,
    providerAccountId,
    publicBaseUrl,
    defaultExpiryDays,
    defaultAllowPartial,
    reconcileIntervalSeconds,
  }
}

function clampInt(raw, fallback, min, max) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

export function sanitizeError(err, cfg = readRazorpayConfig()) {
  let msg = String(err?.error?.description || err?.description || err?.message || 'Razorpay error')
  for (const secret of [cfg.keySecret, cfg.webhookSecret, cfg.keyId]) {
    if (secret && secret.length >= 4) {
      msg = msg.split(secret).join('[redacted]')
    }
  }
  return msg.replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [redacted]').slice(0, 240)
}

export function maskKeyId(keyId) {
  if (!keyId) return ''
  if (keyId.length <= 12) return keyId.slice(0, 4) + '••••'
  return keyId.slice(0, 9) + '••••' + keyId.slice(-4)
}

export function toPaise(val) {
  const s = String(val ?? '').trim()
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw fail(400, 'Invalid monetary amount.')
  const [whole, frac = ''] = s.split('.')
  const big = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'))
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw fail(400, 'Amount exceeds safe integer range.')
  }
  return Number(big)
}

export function paiseToDecimal(paise) {
  const big = BigInt(paise)
  if (big < 0n) throw fail(400, 'Negative currency amount is not allowed.')
  return `${big / 100n}.${String(big % 100n).padStart(2, '0')}`
}

function formatIsoDateInTz(unixSeconds) {
  if (!unixSeconds) return today()
  const dt = new Date(Number(unixSeconds) * 1000)
  if (Number.isNaN(dt.getTime())) return today()
  return new Intl.DateTimeFormat('en-CA', { timeZone: env.APP_TIMEZONE || 'Asia/Kolkata' }).format(
    dt,
  )
}

function formatUtcDatetime(input = Date.now()) {
  const dt = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(dt.getTime())) return new Date().toISOString().slice(0, 19).replace('T', ' ')
  return dt.toISOString().slice(0, 19).replace('T', ' ')
}

function getClient(cfg) {
  if (clientFactory) return clientFactory(cfg)
  if (!cfg.keyId || !cfg.keySecret) {
    throw fail(400, 'Razorpay API credentials are not configured in backend/.env.')
  }
  return new Razorpay({ key_id: cfg.keyId, key_secret: cfg.keySecret })
}

export function isWorkspaceAuthorized(b, cfg = readRazorpayConfig()) {
  return Number(b) === cfg.workspaceId
}

let defaultEnvColReady = false

async function ensureDefaultEnvColumn() {
  if (defaultEnvColReady) return
  try {
    const dbName = env.DB_NAME || 'duespilot'
    const row = await one(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME='payment_settings' AND COLUMN_NAME='default_invoice_environment'",
      [dbName],
    )
    if (!row) {
      await query(
        "ALTER TABLE payment_settings ADD COLUMN default_invoice_environment VARCHAR(16) NOT NULL DEFAULT 'live' AFTER auto_acknowledge_payment",
      ).catch(() => {})
    }
    defaultEnvColReady = true
  } catch {}
}

async function ensurePaymentSettingsRow(b, db = undefined) {
  if (!db) await ensureDefaultEnvColumn()
  const cfg = readRazorpayConfig()
  await query(
    'INSERT IGNORE INTO payment_settings(business_id,allow_partial_payments,link_expiry_days) VALUES(?,?,?)',
    [b, cfg.defaultAllowPartial ? 1 : 0, cfg.defaultExpiryDays],
    db,
  )
  return one('SELECT * FROM payment_settings WHERE business_id=?', [b], db)
}

export async function resolveDefaultInvoiceIsTest(b, db = undefined) {
  const cfg = readRazorpayConfig()
  if (!cfg.enabled || cfg.mode !== 'test' || !isWorkspaceAuthorized(b, cfg)) return false
  const row = await ensurePaymentSettingsRow(b, db).catch(() => null)
  return row?.default_invoice_environment === 'test'
}

export async function assertWorkspaceAuthorized(b) {
  const cfg = readRazorpayConfig()
  if (Number(b) !== cfg.workspaceId) {
    throw fail(403, 'Payment gateway not connected for this workspace.')
  }
  const biz = await one('SELECT id,demo FROM businesses WHERE id=?', [b])
  requireThat(biz && !biz.demo, 403, 'Payment gateway not connected for this workspace.')
  return cfg
}

export function assertConfiguredAndReady(cfg) {
  if (!cfg.enabled) {
    throw fail(
      400,
      'Razorpay online collection is not enabled yet. Set RAZORPAY_ENABLED=true and add Razorpay API credentials in backend/.env.',
    )
  }
  if (!cfg.keyId || !cfg.keySecret) {
    throw fail(400, 'Razorpay Key ID and Key Secret must be set in backend/.env.')
  }
  if (!cfg.validMode || cfg.keyMode === 'invalid' || cfg.modeMismatch) {
    throw fail(
      400,
      `Razorpay Key ID prefix (${cfg.keyMode || 'unknown'}) does not match RAZORPAY_MODE=${cfg.mode}.`,
    )
  }
}

export function assertInvoiceEligibleForMode(inv, cfg) {
  const invTest = Boolean(inv?.is_test)
  if (cfg.mode === 'live' && invTest) {
    throw fail(
      403,
      `This invoice (${inv.number}) is classified as a Test Mode invoice, while Razorpay is configured in Live Mode. Create a live business invoice before collecting real funds.`,
    )
  }
  if (cfg.mode === 'test' && !invTest) {
    throw fail(
      403,
      `This invoice (${inv.number}) is classified as a live business invoice, while Razorpay is configured in Test Mode. Create a test invoice, create a Test Mode copy, or review its classification before generating a test payment link.`,
    )
  }
}

export async function getPaymentSettingsView(b) {
  const cfg = readRazorpayConfig()
  const biz = await one('SELECT id,name,demo FROM businesses WHERE id=?', [b])
  const authorized = Boolean(biz && !biz.demo && isWorkspaceAuthorized(b, cfg))
  const webhookUrl = cfg.publicBaseUrl ? `${cfg.publicBaseUrl}/api/webhooks/razorpay` : ''
  const publicCallbackReady = /^https?:\/\/[^/]+/i.test(cfg.publicBaseUrl)

  if (!authorized) {
    return {
      provider: 'Razorpay',
      authorized: false,
      workspaceId: b,
      workspaceName: biz?.name || '',
      enabled: false,
      connected: false,
      liveAndVerified: false,
      status: 'Payment gateway not connected',
      mode: null,
      environmentLabel: null,
      keyHint: '',
      webhookEnabled: false,
      webhookConfigured: false,
      webhookStatus: 'Not connected',
      pollingEnabled: false,
      pollingWorkerRunning: false,
      pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
      verificationMethod: 'Not connected',
      pollingStatus: 'Disabled',
      publicCallbackReady: false,
      webhookUrl: '',
      allowPartialPayments: false,
      linkExpiryDays: 7,
      autoAttachPaymentLink: false,
      autoAcknowledgePayment: false,
      defaultInvoiceEnvironment: 'live',
      lastVerifiedAt: null,
      lastWebhookAt: null,
      lastPollAttemptAt: null,
      nextPollAt: null,
      lastReconciledAt: null,
      lastError: '',
      summary:
        'Payment gateway not connected. Online Razorpay collection is bound only to the authorized merchant workspace.',
    }
  }

  const row = await ensurePaymentSettingsRow(b)
  const anyEnvSet = Boolean(cfg.enabled || cfg.keyId || cfg.keySecret)
  const completeCreds = Boolean(
    cfg.enabled &&
      cfg.keyId &&
      cfg.keySecret &&
      (!cfg.webhookEnabled || cfg.webhookSecret),
  )

  let status = 'Not configured'
  let errorMsg = row?.last_error || ''
  if (anyEnvSet) {
    if (!cfg.validMode || cfg.keyMode === 'invalid' || cfg.modeMismatch) {
      status = 'Connection error'
      const incompatiblePrefix = `RAZORPAY_MODE=${cfg.mode} is incompatible with configured Key ID prefix (${cfg.keyMode || 'invalid'}).`
      if (!errorMsg || /incompatible/i.test(errorMsg)) errorMsg = incompatiblePrefix
    } else if (!completeCreds) {
      status = 'Configuration incomplete'
    } else if (/incompatible with configured Key ID prefix/i.test(errorMsg)) {
      errorMsg = ''
    }
    if (status !== 'Connection error' && status !== 'Configuration incomplete') {
      if (errorMsg) {
        status = 'Connection error'
      } else if (!row?.last_verified_at) {
        status = 'Configuration incomplete'
      } else if (cfg.mode === 'test') {
        status =
          cfg.webhookEnabled && row?.last_webhook_at
            ? 'Connected & Verified (Test Mode)'
            : cfg.pollingEnabled
              ? 'Connected (Test Mode · API Polling)'
              : 'Connected (Test Mode)'
      } else if (!cfg.webhookEnabled || !row?.last_webhook_at) {
        status = 'Credentials verified — webhook pending'
      } else {
        status = 'Live & verified'
      }
    }
  }

  const connected = Boolean(
    completeCreds && !errorMsg && row?.last_verified_at && status !== 'Connection error',
  )
  const pollingWorkerRunning = Boolean(cfg.enabled && cfg.pollingEnabled && pollingWorkerState.running)
  const webhookStatus = !cfg.webhookEnabled
    ? 'Not configured'
    : !cfg.webhookSecret
      ? 'Secret missing'
      : row?.last_webhook_at
        ? 'Verified'
        : 'Configured — awaiting event'
  const verificationMethod = cfg.pollingEnabled
    ? cfg.webhookEnabled && row?.last_webhook_at
      ? 'Webhooks + API Polling'
      : 'API Polling'
    : cfg.webhookEnabled
      ? 'Webhooks'
      : 'Manual Sync'

  return {
    provider: 'Razorpay',
    authorized: true,
    workspaceId: cfg.workspaceId,
    workspaceName: biz.name,
    enabled: cfg.enabled,
    connected,
    liveAndVerified: status === 'Live & verified' && cfg.mode === 'live',
    status,
    mode: cfg.mode,
    keyMode: cfg.keyMode,
    modeMismatch: cfg.modeMismatch,
    environmentLabel: cfg.mode === 'test' ? 'Test' : 'Live',
    keyHint: maskKeyId(cfg.keyId),
    webhookEnabled: cfg.webhookEnabled,
    webhookConfigured: Boolean(cfg.webhookEnabled && cfg.webhookSecret),
    webhookStatus,
    pollingEnabled: cfg.pollingEnabled,
    pollingWorkerRunning,
    pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
    verificationMethod,
    pollingStatus: cfg.pollingEnabled
      ? pollingWorkerRunning
        ? row?.polling_status || 'Active'
        : row?.polling_status || 'Scheduled'
      : 'Disabled',
    publicCallbackReady,
    webhookUrl,
    allowPartialPayments: Boolean(row?.allow_partial_payments),
    linkExpiryDays: Number(row?.link_expiry_days || cfg.defaultExpiryDays),
    autoAttachPaymentLink: Boolean(row?.auto_attach_payment_link),
    autoAcknowledgePayment: Boolean(row?.auto_acknowledge_payment),
    defaultInvoiceEnvironment:
      cfg.mode === 'test' && row?.default_invoice_environment === 'test' ? 'test' : 'live',
    lastVerifiedAt: row?.last_verified_at || null,
    lastWebhookAt: row?.last_webhook_at || null,
    lastPollAttemptAt: row?.last_poll_attempt_at || pollingWorkerState.lastTickAt || null,
    nextPollAt: row?.next_poll_at || pollingWorkerState.nextTickAt || null,
    lastReconciledAt: row?.last_reconciled_at || null,
    lastError: errorMsg,
    summary: buildStatusSummary(status, cfg, publicCallbackReady, pollingWorkerRunning),
  }
}

function buildStatusSummary(status, cfg, publicCallbackReady, pollingWorkerRunning) {
  if (status === 'Not configured') {
    return 'Add your Razorpay API keys in backend/.env to enable online UPI, card, and netbanking payment links.'
  }
  if (status === 'Configuration incomplete') {
    if (!cfg.enabled) return 'RAZORPAY_ENABLED is false. Enable it after adding your Razorpay keys.'
    if (!cfg.keyId || !cfg.keySecret) {
      return 'Add missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET in backend/.env.'
    }
    if (cfg.webhookEnabled && !cfg.webhookSecret) {
      return 'RAZORPAY_WEBHOOK_ENABLED is true, so RAZORPAY_WEBHOOK_SECRET is required.'
    }
    return `Razorpay ${cfg.mode === 'test' ? 'Test Mode' : 'Live'} credentials are set. Click Test Connection to verify API access.`
  }
  if (status === 'Connection error') {
    return 'Razorpay configuration or connectivity failed verification. Review the error below and retest.'
  }
  if (cfg.mode === 'test') {
    if (cfg.pollingEnabled && pollingWorkerRunning) {
      return 'Automatic payment verification is active through Razorpay API polling. Webhooks are not required for local development.'
    }
    return cfg.pollingEnabled
      ? 'Razorpay Test Mode API credentials verified. Localhost API polling starts when the server job scheduler runs.'
      : 'Razorpay Test Mode API credentials verified.'
  }
  if (status === 'Credentials verified — webhook pending') {
    return publicCallbackReady
      ? 'API credentials verified. Configure your webhook in Razorpay Dashboard pointing to the Webhook URL below.'
      : 'API credentials verified. Configure PUBLIC_BASE_URL and register the webhook URL in Razorpay Dashboard.'
  }
  return 'Connected and live: Razorpay Standard Payment Links and verified webhook reconciliation are active.'
}

export async function updatePaymentSettings(b, patch = {}) {
  await assertWorkspaceAuthorized(b)
  const existing = await ensurePaymentSettingsRow(b)
  const allowPartial =
    patch.allowPartialPayments === undefined
      ? Number(existing.allow_partial_payments)
      : patch.allowPartialPayments
        ? 1
        : 0
  const linkExpiryDays =
    patch.linkExpiryDays === undefined
      ? Number(existing.link_expiry_days)
      : clampInt(patch.linkExpiryDays, existing.link_expiry_days, 1, 90)
  const autoAttach =
    patch.autoAttachPaymentLink === undefined
      ? Number(existing.auto_attach_payment_link)
      : patch.autoAttachPaymentLink
        ? 1
        : 0
  const autoAck =
    patch.autoAcknowledgePayment === undefined
      ? Number(existing.auto_acknowledge_payment)
      : patch.autoAcknowledgePayment
        ? 1
        : 0
  let defaultEnv = existing.default_invoice_environment === 'test' ? 'test' : 'live'
  if (patch.defaultInvoiceEnvironment !== undefined) {
    const cfg = readRazorpayConfig()
    const nextEnv = patch.defaultInvoiceEnvironment === 'test' ? 'test' : 'live'
    if (nextEnv === 'test' && cfg.mode !== 'test') {
      throw fail(
        409,
        'Default new invoice environment can only be set to Test Mode when RAZORPAY_MODE=test.',
      )
    }
    defaultEnv = nextEnv
  }
  await query(
    'UPDATE payment_settings SET allow_partial_payments=?,link_expiry_days=?,auto_attach_payment_link=?,auto_acknowledge_payment=?,default_invoice_environment=? WHERE business_id=?',
    [allowPartial, linkExpiryDays, autoAttach, autoAck, defaultEnv, b],
  )
  return getPaymentSettingsView(b)
}

export async function testConnection(b) {
  const cfg = await assertWorkspaceAuthorized(b)
  await ensurePaymentSettingsRow(b)
  try {
    assertConfiguredAndReady(cfg)
    const client = getClient(cfg)
    const res = await client.paymentLink.all({ count: 1 })
    if (!res || typeof res !== 'object') {
      throw new Error('Unexpected empty response from Razorpay API.')
    }
    const row = await ensurePaymentSettingsRow(b)
    const nextStatus =
      cfg.mode === 'test'
        ? cfg.webhookEnabled && row?.last_webhook_at
          ? 'Connected & Verified (Test Mode)'
          : cfg.pollingEnabled
            ? 'Connected (Test Mode · API Polling)'
            : 'Connected (Test Mode)'
        : !cfg.webhookEnabled || !cfg.webhookSecret
          ? 'Credentials verified — webhook pending'
          : row?.last_webhook_at
            ? 'Live & verified'
            : 'Credentials verified — webhook pending'
    await query(
      "UPDATE payment_settings SET last_verified_at=UTC_TIMESTAMP(),last_error='',connection_status=? WHERE business_id=?",
      [nextStatus, b],
    )
    return { ok: true, settings: await getPaymentSettingsView(b) }
  } catch (err) {
    const safeMsg = sanitizeError(err, cfg)
    await query(
      "UPDATE payment_settings SET last_error=?,connection_status='Connection error' WHERE business_id=?",
      [safeMsg, b],
    )
    return {
      ok: false,
      error: safeMsg,
      settings: await getPaymentSettingsView(b),
    }
  }
}

export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false
  const bodyBuf = Buffer.isBuffer(rawBody)
    ? rawBody
    : typeof rawBody === 'string'
      ? Buffer.from(rawBody, 'utf8')
      : null
  if (!bodyBuf || !bodyBuf.length) return false
  const sig = String(signature).trim()
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false
  const expectedHex = createHmac('sha256', secret).update(bodyBuf).digest('hex')
  return timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(sig.toLowerCase(), 'hex'))
}

export function verifyCallbackSignature(params, keySecret) {
  if (!keySecret || !params) return false
  const paymentLinkId = String(params.razorpay_payment_link_id || '')
  const refId = String(params.razorpay_payment_link_reference_id || '')
  const status = String(params.razorpay_payment_link_status || '')
  const paymentId = String(params.razorpay_payment_id || '')
  const signature = String(params.razorpay_signature || '').trim()
  if (!paymentLinkId || !paymentId || !status || !/^[0-9a-f]{64}$/i.test(signature)) {
    return false
  }
  const payload = `${paymentLinkId}|${refId}|${status}|${paymentId}`
  const expectedHex = createHmac('sha256', keySecret).update(payload).digest('hex')
  return timingSafeEqual(
    Buffer.from(expectedHex, 'hex'),
    Buffer.from(signature.toLowerCase(), 'hex'),
  )
}

function makeReferenceId(b, invoiceId) {
  return `DP_${b}_${invoiceId}_${randomBytes(5).toString('hex')}`.slice(0, 40)
}

// Resolve identity from our own account-scoped row, never from payer-supplied notes.
async function fetchBoundLink(client, row) {
  const link = await client.paymentLink.fetch(row.provider_payment_link_id)
  requireThat(
    link?.id === row.provider_payment_link_id && link.reference_id === row.reference_id &&
      link.currency === 'INR' && Number(link.amount) === Number(row.amount_paise),
    502,
    'Provider payment link does not match the recorded link.',
  )
  return link
}

function paymentEntries(link) {
  return Array.isArray(link.payments) ? link.payments : link.payments ? [link.payments] : []
}

function hasPayment(link, id) {
  return paymentEntries(link).some((entry) => (entry?.payment_id || entry?.id) === id)
}

async function fetchBoundPayment(client, id) {
  const payment = await client.payments.fetch(id)
  requireThat(payment?.id === id, 502, 'Provider payment ID mismatch.')
  if (payment.status === 'captured' || payment.status === 'refunded') {
    requireThat(payment.currency === 'INR', 502, 'Provider payment currency mismatch.')
    requireThat(Number.isSafeInteger(payment.amount) && payment.amount > 0, 502, 'Invalid payment amount in paise.')
  }
  return payment
}

function isLinkExpired(row) {
  if (!row.expires_at) return false
  const expMs = Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z')
  return Number.isFinite(expMs) && expMs <= Date.now()
}

async function upsertPaymentLinkRecord(db, b, invoiceId, cfg, plink, extra = {}) {
  const amountPaise = Number(plink.amount || extra.amountPaise || 0)
  const amountPaidPaise = Number(plink.amount_paid || 0)
  const expiresAt = plink.expire_by
    ? formatUtcDatetime(Number(plink.expire_by) * 1000)
    : extra.expiresAt || null
  const cancelledAt = plink.cancelled_at ? formatUtcDatetime(Number(plink.cancelled_at) * 1000) : null
  await query(
    `INSERT INTO payment_links(
      business_id,invoice_id,provider,provider_account_id,provider_mode,is_test,
      provider_payment_link_id,reference_id,short_url,amount,amount_paise,amount_paid_paise,
      currency,accept_partial,is_tranche,status,callback_url,expires_at,cancelled_at,last_synced_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())
    ON DUPLICATE KEY UPDATE
      short_url=VALUES(short_url),
      amount_paid_paise=VALUES(amount_paid_paise),
      status=IF(status='superseded' AND VALUES(status)='partially_paid','superseded',VALUES(status)),
      cancelled_at=COALESCE(VALUES(cancelled_at),cancelled_at),
      expires_at=COALESCE(VALUES(expires_at),expires_at),
      last_synced_at=UTC_TIMESTAMP()`,
    [
      b,
      invoiceId,
      'razorpay',
      cfg.providerAccountId,
      cfg.mode,
      cfg.mode === 'test' || extra.isTest ? 1 : 0,
      plink.id,
      plink.reference_id || extra.referenceId || makeReferenceId(b, invoiceId),
      plink.short_url,
      paiseToDecimal(amountPaise),
      amountPaise,
      amountPaidPaise,
      String(plink.currency || 'INR').toUpperCase(),
      plink.accept_partial ? 1 : 0,
      extra.isTranche ? 1 : 0,
      plink.status || 'created',
      plink.callback_url || extra.callbackUrl || null,
      expiresAt,
      cancelledAt,
    ],
    db,
  )
  return one(
    'SELECT * FROM payment_links WHERE provider_account_id=? AND provider_mode=? AND provider_payment_link_id=?',
    [cfg.providerAccountId, cfg.mode, plink.id],
    db,
  )
}

async function recoverUncertainOperations(b, invoiceId, cfg, client) {
  const pendingOps = await query(
    "SELECT * FROM payment_link_operations WHERE business_id=? AND invoice_id=? AND status IN ('Pending','Uncertain') ORDER BY id DESC LIMIT 5",
    [b, invoiceId],
  )
  for (const op of pendingOps) {
    try {
      const res = await client.paymentLink.all({ reference_id: op.reference_id })
      const found = (res?.payment_links || []).find((p) => p.reference_id === op.reference_id)
      if (found) {
        await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, found, {
          amountPaise: op.amount_paise,
          referenceId: op.reference_id,
        })
        await query(
          "UPDATE payment_link_operations SET status='Completed',provider_payment_link_id=? WHERE id=?",
          [found.id, op.id],
        )
      } else if (op.status === 'Pending') {
        await query("UPDATE payment_link_operations SET status='Aborted' WHERE id=?", [op.id])
      } else if (op.status === 'Uncertain' && /exceeds maximum amount|BAD_REQUEST_ERROR/i.test(op.last_error || '')) {
        await query("UPDATE payment_link_operations SET status='Failed' WHERE id=?", [op.id])
      }
    } catch (e) {
      await query('UPDATE payment_link_operations SET last_error=? WHERE id=?', [
        sanitizeError(e, cfg),
        op.id,
      ])
    }
  }
}

export async function getOrCreatePaymentLink(b, invoiceId, opts = {}) {
  const cfg = await assertWorkspaceAuthorized(b)
  assertConfiguredAndReady(cfg)
  const client = getClient(cfg)

  return exclusive(`duespilot:plink:${b}:${invoiceId}`, async () => {
    const biz = await one('SELECT name FROM businesses WHERE id=?', [b])
    const settingsRow = await ensurePaymentSettingsRow(b)
    await recoverUncertainOperations(b, invoiceId, cfg, client)

    let inv = await loadInvoice(b, invoiceId)
    assertInvoiceEligibleForMode(inv, cfg)
    requireThat(!inv.archived, 400, 'Cannot generate payment link for an archived invoice.')
    requireThat(Number(inv.outstanding) > 0, 400, 'Invoice is already settled with zero balance due.')
    requireThat(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.email || ''),
      400,
      'Buyer email address is required before generating a Razorpay payment link.',
    )

    const existingLinks = await query(
      "SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND status IN ('created','partially_paid') ORDER BY id DESC",
      [b, invoiceId, cfg.providerAccountId, cfg.mode],
    )

    let activeLink = null
    for (const row of existingLinks) {
      const remote = await fetchBoundLink(client, row)
      const synced = await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, remote)
      await reconcilePaymentLinkPayments(b, invoiceId, cfg, client, remote, 'Razorpay Poll')
      inv = await loadInvoice(b, invoiceId)
      if (Number(inv.outstanding) <= 0) {
        return {
          alreadyPaid: true,
          reused: false,
          invoice: inv,
          link: synced,
        }
      }
      const outstandingPaise = toPaise(inv.outstanding)
      const linkRemainingPaise = Number(synced.amount_paise) - Number(synced.amount_paid_paise)
      const expired = isLinkExpired(synced) || !['created', 'partially_paid'].includes(synced.status)
      const matchesEligible =
        linkRemainingPaise > 0 &&
        linkRemainingPaise <= outstandingPaise &&
        (linkRemainingPaise === outstandingPaise || Boolean(synced.is_tranche))
      if (!expired && !opts.forceNew && matchesEligible) {
        activeLink = synced
        break
      }
      if (!expired && synced.status === 'created') {
        try {
          const cancelled = await client.paymentLink.cancel(synced.provider_payment_link_id)
          await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, cancelled)
          await activity(
            undefined,
            b,
            invoiceId,
            'cancel_payment_link',
            `Cancelled outdated payment link ${synced.provider_payment_link_id} before creating link for updated balance.`,
          )
        } catch (err) {
          await query('UPDATE payment_links SET last_synced_at=UTC_TIMESTAMP() WHERE id=?', [
            synced.id,
          ])
          throw fail(409, 'Could not cancel previous payment link: ' + sanitizeError(err, cfg))
        }
      } else if (!expired && synced.status === 'partially_paid' && linkRemainingPaise !== outstandingPaise) {
        await query("UPDATE payment_links SET status='superseded' WHERE id=?", [synced.id])
      }
    }

    if (activeLink) {
      return {
        alreadyPaid: false,
        reused: true,
        invoice: inv,
        link: activeLink,
      }
    }

    const outstandingPaise = toPaise(inv.outstanding)
    requireThat(
      outstandingPaise >= 100,
      400,
      'Outstanding amount must be at least INR 1.00 to generate a Razorpay payment link.',
    )

    const expiryDays = clampInt(
      opts.expiryDays ?? settingsRow.link_expiry_days ?? cfg.defaultExpiryDays,
      cfg.defaultExpiryDays,
      1,
      90,
    )
    const allowPartial =
      (opts.acceptPartial ?? Boolean(settingsRow.allow_partial_payments)) && outstandingPaise >= 200
    const expireBy = Math.floor(Date.now() / 1000) + expiryDays * 86400
    const referenceId = makeReferenceId(b, invoiceId)
    const requestKey = opts.requestKey || `plink_${referenceId}`
    const callbackUrl = /^https?:\/\/[^/]+/i.test(cfg.publicBaseUrl)
      ? `${cfg.publicBaseUrl}/payment/status`
      : null

    let targetPaise = outstandingPaise
    let isTranche = false
    if (opts.amountPaise && Number(opts.amountPaise) >= 100 && Number(opts.amountPaise) < outstandingPaise) {
      targetPaise = Math.trunc(Number(opts.amountPaise))
      isTranche = true
    }

    const opInsert = await query(
      `INSERT INTO payment_link_operations(business_id,invoice_id,reference_id,request_key,amount_paise,currency,status)
       VALUES(?,?,?,?,?,?,?)`,
      [b, invoiceId, referenceId, requestKey, targetPaise, 'INR', 'Pending'],
    )

    const buildBody = (amtPaise, refId) => {
      const partialEnabled = allowPartial && amtPaise >= 200
      return {
        amount: amtPaise,
        currency: 'INR',
        accept_partial: partialEnabled,
        ...(partialEnabled ? { first_min_partial_amount: 100 } : {}),
        expire_by: expireBy,
        reference_id: refId,
        description: `Invoice ${inv.number}${amtPaise < outstandingPaise ? ' (Installment)' : ''} - ${biz?.name || 'DuesPilot'}`.slice(0, 250),
        customer: {
          name: String(inv.buyer || 'Customer').slice(0, 80),
          email: inv.email,
        },
        notify: { sms: false, email: false },
        reminder_enable: false,
        notes: {
          invoice_id: String(invoiceId),
          invoice_number: String(inv.number).slice(0, 80),
          workspace_id: String(b),
          reference_id: refId,
          ...(amtPaise < outstandingPaise ? { tranche_of_inr: inv.outstanding } : {}),
        },
        ...(callbackUrl ? { callback_url: callbackUrl, callback_method: 'get' } : {}),
      }
    }

    let created
    let actualAmountPaise = targetPaise
    let actualRefId = referenceId
    try {
      created = await client.paymentLink.create(buildBody(targetPaise, referenceId))
    } catch (err) {
      const safe = sanitizeError(err, cfg)
      if (/exceeds maximum amount/i.test(safe) && allowPartial && !opts.fullOnly && targetPaise > 5000000) {
        const trancheCaps = [5000000, 2500000, 1000000].filter((cap) => cap < targetPaise)
        let lastCapErr = safe
        for (const capPaise of trancheCaps) {
          try {
            actualRefId = makeReferenceId(b, invoiceId)
            created = await client.paymentLink.create(buildBody(capPaise, actualRefId))
            actualAmountPaise = capPaise
            isTranche = true
            await query(
              'UPDATE payment_link_operations SET reference_id=?,amount_paise=? WHERE id=?',
              [actualRefId, actualAmountPaise, opInsert.insertId],
            )
            break
          } catch (capErr) {
            lastCapErr = sanitizeError(capErr, cfg)
            if (!/exceeds maximum amount/i.test(lastCapErr)) break
          }
        }
        if (!created) {
          await query(
            "UPDATE payment_link_operations SET status='Failed',last_error=? WHERE id=?",
            [lastCapErr, opInsert.insertId],
          )
          throw fail(502, `Failed to create Razorpay payment link: ${lastCapErr}`)
        }
      } else {
        const finalStatus = err?.statusCode === 400 || err?.error?.code === 'BAD_REQUEST_ERROR' ? 'Failed' : 'Uncertain'
        await query('UPDATE payment_link_operations SET status=?,last_error=? WHERE id=?', [
          finalStatus,
          safe,
          opInsert.insertId,
        ])
        throw fail(502, `Failed to create Razorpay payment link: ${safe}`)
      }
    }

    const linkRow = await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, created, {
      amountPaise: actualAmountPaise,
      referenceId: actualRefId,
      callbackUrl,
      isTest: Boolean(inv.is_test || cfg.mode === 'test'),
      isTranche,
    })
    await query(
      "UPDATE payment_link_operations SET status='Completed',provider_payment_link_id=? WHERE id=?",
      [created.id, opInsert.insertId],
    )
    await activity(
      undefined,
      b,
      invoiceId,
      'create_payment_link',
      `Created Razorpay ${cfg.mode === 'test' ? 'Test Mode ' : ''}${isTranche ? 'installment tranche ' : ''}payment link for ${inv.number} (${paiseToDecimal(actualAmountPaise)} INR${isTranche ? ' toward ' + inv.outstanding + ' INR balance' : ''}).`,
      opts.runId || null,
      { referenceId: actualRefId, amountPaise: actualAmountPaise, isTranche, acceptPartial: allowPartial, mode: cfg.mode },
      { id: created.id, shortUrl: created.short_url, mode: cfg.mode, isTranche },
    )
    return {
      alreadyPaid: false,
      reused: false,
      invoice: inv,
      link: linkRow,
    }
  })
}

export async function cancelPaymentLink(b, invoiceId, linkId) {
  const cfg = await assertWorkspaceAuthorized(b)
  assertConfiguredAndReady(cfg)
  const client = getClient(cfg)

  return exclusive(`duespilot:plink:${b}:${invoiceId}`, async () => {
    const row = linkId
      ? await one('SELECT * FROM payment_links WHERE id=? AND business_id=? AND invoice_id=?', [
          linkId,
          b,
          invoiceId,
        ])
      : await one(
          "SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? AND status='created' ORDER BY id DESC LIMIT 1",
          [b, invoiceId],
        )
    requireThat(row, 404, 'Payment link not found.')
    const remote = await fetchBoundLink(client, row)
    const fresh = await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, remote)
    await reconcilePaymentLinkPayments(b, invoiceId, cfg, client, remote, 'Razorpay Poll')

    if (fresh.status === 'cancelled') return { cancelled: true, link: fresh }
    requireThat(
      fresh.status === 'created',
      409,
      `Cannot cancel a payment link with status "${fresh.status}".`,
    )
    const cancelled = await client.paymentLink.cancel(fresh.provider_payment_link_id)
    const updated = await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, cancelled)
    await activity(
      undefined,
      b,
      invoiceId,
      'cancel_payment_link',
      `Cancelled Razorpay payment link ${updated.provider_payment_link_id}.`,
    )
    return { cancelled: true, link: updated }
  })
}

export async function listInvoicePaymentLinks(b, invoiceId) {
  const links = await query(
    'SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? ORDER BY id DESC',
    [b, invoiceId],
  )
  const reconciliations = await query(
    'SELECT * FROM payment_reconciliations WHERE business_id=? AND invoice_id=? ORDER BY id DESC LIMIT 30',
    [b, invoiceId],
  )
  return { links, reconciliations }
}

async function applyVerifiedCapturedPayment({
  b,
  invoiceId,
  cfg,
  payment,
  plinkId = null,
  verificationSource,
}) {
  const currency = String(payment.currency || '').toUpperCase()
  const payId = payment.id
  const paidPaise = Number(payment.amount)
  const paidDecimal = paiseToDecimal(paidPaise)

  if (currency !== 'INR') {
    await tx(async (db) => {
      const existing = await one(
        "SELECT id FROM payment_reconciliations WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='Mismatch' AND external_ref=?",
        [cfg.providerAccountId, cfg.mode, payId],
        db,
      )
      if (existing) return
      await query(
        `INSERT INTO payment_reconciliations(
          business_id,invoice_id,event_kind,provider,provider_account_id,provider_mode,
          provider_payment_id,external_ref,amount,status,summary,details
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          b,
          invoiceId,
          'Mismatch',
          'razorpay',
          cfg.providerAccountId,
          cfg.mode,
          payId,
          payId,
          paidDecimal,
          'NeedsReview',
          `Currency mismatch (${currency}) on Razorpay payment ${payId}.`,
          JSON.stringify({ currency, amount: payment.amount, verificationSource }),
        ],
        db,
      )
      await activity(
        db,
        b,
        invoiceId,
        'payment_reconciliation',
        `Rejected automatic credit for ${payId}: unexpected currency ${currency}.`,
      )
    })
    return { applied: false, reason: 'currency_mismatch' }
  }

  const methodLabel = `Razorpay (${String(payment.method || 'online').toUpperCase()})`
  const paidOn = formatIsoDateInTz(payment.created_at)
  const verifiedAt = formatUtcDatetime()

  const outcome = await tx(async (db) => {
    const inv = await loadInvoice(b, invoiceId, db, true)
    const invTest = Boolean(inv.is_test)
    if ((cfg.mode === 'test' && !invTest) || (cfg.mode === 'live' && invTest)) {
      await query(
        `INSERT IGNORE INTO payment_reconciliations(
          business_id,invoice_id,event_kind,provider,provider_account_id,provider_mode,
          provider_payment_id,external_ref,amount,status,summary,details
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          b,
          invoiceId,
          'Mismatch',
          'razorpay',
          cfg.providerAccountId,
          cfg.mode,
          payId,
          payId,
          paidDecimal,
          'NeedsReview',
          `Environment mismatch: ${cfg.mode} payment ${payId} blocked from ${invTest ? 'test' : 'production'} invoice ${inv.number}.`,
          JSON.stringify({ mode: cfg.mode, invoiceIsTest: invTest, verificationSource }),
        ],
        db,
      )
      return { applied: false, reason: 'environment_mismatch', fullyPaid: false }
    }
    const dupPay = await one(
      'SELECT id FROM payments WHERE provider_account_id=? AND provider_mode=? AND provider_payment_id=?',
      [cfg.providerAccountId, cfg.mode, payId],
      db,
    )
    if (dupPay) return { applied: false, duplicate: true, fullyPaid: false }

    const dupRec = await one(
      "SELECT id FROM payment_reconciliations WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='Overpayment' AND external_ref=?",
      [cfg.providerAccountId, cfg.mode, payId],
      db,
    )
    if (dupRec) return { applied: false, duplicate: true, fullyPaid: false }

    const outstandingPaise = toPaise(inv.outstanding)

    if (outstandingPaise <= 0) {
      await recordPaymentOverpaymentReview(db, b, invoiceId, {
        providerAccountId: cfg.providerAccountId,
        providerMode: cfg.mode,
        providerPaymentId: payId,
        paymentLinkId: plinkId,
        creditedAmount: '0.00',
        excessAmount: paidDecimal,
        summary: `Late or duplicate Razorpay payment ${payId} (${paidDecimal} INR) arrived after invoice ${inv.number} was settled.`,
        details: { verificationSource, method: methodLabel, paidOn },
      })
      return { applied: false, overpayment: true, fullyPaid: false }
    }

    const creditPaise = Math.min(paidPaise, outstandingPaise)
    const excessPaise = Math.max(0, paidPaise - outstandingPaise)
    const creditDecimal = paiseToDecimal(creditPaise)

    const ps = await ensurePaymentSettingsRow(b, db)
    const openDispute = await one(
      "SELECT id FROM payment_reconciliations WHERE business_id=? AND invoice_id=? AND event_kind='Dispute' AND status='NeedsReview' LIMIT 1",
      [b, invoiceId],
      db,
    )
    const shouldQueueAi = Boolean(ps?.auto_acknowledge_payment) && !openDispute && excessPaise === 0

    const recorded = await recordVerifiedProviderPayment(db, b, invoiceId, {
      amount: creditDecimal,
      paid_on: paidOn,
      method: methodLabel,
      reference: payId,
      payment_source: 'Razorpay',
      provider_payment_id: payId,
      provider_payment_link_id: plinkId,
      provider_order_id: payment.order_id || null,
      provider_account_id: cfg.providerAccountId,
      provider_mode: cfg.mode,
      is_test: Boolean(cfg.mode === 'test' || inv.is_test),
      verification_source: verificationSource,
      verified_at: verifiedAt,
      request_key: `rzp_${payId}`.slice(0, 80),
      currency: 'INR',
    })

    const recInsert = await query(
      `INSERT INTO payment_reconciliations(
        business_id,invoice_id,payment_id,event_kind,provider,provider_account_id,provider_mode,
        provider_payment_id,external_ref,amount,excess_amount,status,summary,details,ai_status,resolved_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
      [
        b,
        invoiceId,
        recorded.paymentId,
        'Payment',
        'razorpay',
        cfg.providerAccountId,
        cfg.mode,
        payId,
        payId,
        creditDecimal,
        paiseToDecimal(excessPaise),
        excessPaise > 0 ? 'NeedsReview' : 'Reconciled',
        `Verified Razorpay ${cfg.mode === 'test' ? 'Test Mode ' : ''}payment ${payId} via ${verificationSource}.`,
        JSON.stringify({
          method: methodLabel,
          paidOn,
          orderId: payment.order_id || null,
          mode: cfg.mode,
          isTest: Boolean(cfg.mode === 'test' || inv.is_test),
          partial: !recorded.full,
          remainingAfterPayment: recorded.invoice?.outstanding || '0.00',
        }),
        shouldQueueAi ? 'Pending' : 'Skipped',
      ],
      db,
    )

    if (excessPaise > 0) {
      await recordPaymentOverpaymentReview(db, b, invoiceId, {
        providerAccountId: cfg.providerAccountId,
        providerMode: cfg.mode,
        providerPaymentId: payId,
        paymentLinkId: plinkId,
        paymentId: recorded.paymentId,
        creditedAmount: creditDecimal,
        excessAmount: paiseToDecimal(excessPaise),
        summary: `Overpayment on ${inv.number}: Razorpay captured ${paidDecimal} INR while remaining balance was ${creditDecimal} INR.`,
        details: { verificationSource, method: methodLabel, paidOn },
      })
    }

    if (recorded.full && plinkId) {
      await query(
        "UPDATE payment_links SET status='paid',amount_paid_paise=GREATEST(amount_paid_paise,amount_paise),last_synced_at=UTC_TIMESTAMP() WHERE business_id=? AND invoice_id=? AND provider_payment_link_id=?",
        [b, invoiceId, plinkId],
        db,
      )
    }

    return {
      applied: true,
      fullyPaid: recorded.full,
      partial: !recorded.full,
      paymentId: recorded.paymentId,
      reconciliationId: recInsert.insertId,
      providerPaymentId: payId,
      amount: creditDecimal,
      remainingBalance: recorded.invoice?.outstanding || '0.00',
      method: methodLabel,
      paidOn,
    }
  })

  if (outcome.applied) {
    await triggerAcknowledgementIfEnabled(b, invoiceId, outcome)
  }
  return outcome
}

async function triggerAcknowledgementIfEnabled(b, invoiceId, paymentOutcome) {
  const settings = await ensurePaymentSettingsRow(b)
  if (!settings?.auto_acknowledge_payment) return false
  const openDispute = await one(
    "SELECT id FROM payment_reconciliations WHERE business_id=? AND invoice_id=? AND event_kind='Dispute' AND status='NeedsReview' LIMIT 1",
    [b, invoiceId],
  )
  if (openDispute) return false
  if (!settlementListener) return false

  const recId = paymentOutcome.reconciliationId
  const claim = recId
    ? await query(
        "UPDATE payment_reconciliations SET ai_status='Processing',ai_attempts=ai_attempts+1 WHERE id=? AND business_id=? AND invoice_id=? AND ai_status IN ('Pending','Failed') AND ack_approval_id IS NULL",
        [recId, b, invoiceId],
      )
    : await query(
        "UPDATE payment_reconciliations SET ai_status='Processing',ai_attempts=ai_attempts+1 WHERE business_id=? AND invoice_id=? AND provider_payment_id=? AND event_kind='Payment' AND ai_status IN ('Pending','Failed') AND ack_approval_id IS NULL",
        [b, invoiceId, paymentOutcome.providerPaymentId || ''],
      )
  if (!claim?.affectedRows) return false

  try {
    await settlementListener({
      businessId: b,
      invoiceId,
      reconciliationId: recId || null,
      ...paymentOutcome,
    })
    return true
  } catch (err) {
    const safe = sanitizeError(err)
    await query(
      "UPDATE payment_reconciliations SET ai_status='Failed',ai_error=? WHERE id=? AND ack_approval_id IS NULL",
      [safe.slice(0, 240), recId],
    ).catch(() => {})
    await activity(
      undefined,
      b,
      invoiceId,
      'payment_acknowledgement',
      `Payment verified (${paymentOutcome.amount} INR); acknowledgement queued for retry: ${safe}`,
    )
    return false
  }
}

export async function processPendingPaymentAi(b) {
  const cfg = readRazorpayConfig()
  if (Number(b) !== cfg.workspaceId || !settlementListener) return 0
  const s = await ensurePaymentSettingsRow(b)
  if (!s?.auto_acknowledge_payment) return 0

  const rows = await query(
    `SELECT pr.id reconciliation_id, pr.business_id, pr.invoice_id, pr.payment_id, pr.provider_payment_id, pr.amount, pr.details
     FROM payment_reconciliations pr
     JOIN invoice_balances i ON i.id = pr.invoice_id AND i.business_id = pr.business_id
     WHERE pr.business_id = ?
       AND pr.event_kind = 'Payment'
       AND pr.ack_approval_id IS NULL
       AND pr.ai_attempts < 5
       AND pr.created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)
       AND i.archived = 0
       AND (
         pr.ai_status = 'Pending'
         OR (pr.ai_status = 'Failed' AND pr.updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 SECOND))
         OR (pr.ai_status = 'Processing' AND pr.updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 MINUTE))
       )
     ORDER BY pr.id ASC
     LIMIT 5`,
    [b],
  )
  let dispatched = 0
  for (const row of rows) {
    let parsedDetails = {}
    try {
      parsedDetails = typeof row.details === 'string' ? JSON.parse(row.details) : row.details || {}
    } catch {
      parsedDetails = {}
    }
    const ok = await triggerAcknowledgementIfEnabled(b, row.invoice_id, {
      applied: true,
      reconciliationId: row.reconciliation_id,
      paymentId: row.payment_id,
      providerPaymentId: row.provider_payment_id,
      amount: String(row.amount || '0.00'),
      method: parsedDetails.method || 'Razorpay',
      paidOn: parsedDetails.paidOn || today(),
      partial: Boolean(parsedDetails.partial),
      fullyPaid: !parsedDetails.partial,
    })
    if (ok) dispatched++
  }
  return dispatched
}

async function syncPaymentRefunds(b, invoiceId, cfg, client, payment, verificationSource) {
  let refunds = []
  if (typeof client.payments?.fetchMultipleRefund === 'function') {
    const res = await client.payments.fetchMultipleRefund(payment.id, { count: 25 })
    refunds = res?.items || []
  }
  for (const rfnd of refunds) {
    await applyVerifiedRefund({
      b,
      invoiceId,
      cfg,
      refund: rfnd,
      verificationSource,
    })
  }
}

async function applyVerifiedRefund({ b, invoiceId, cfg, refund, verificationSource }) {
  const refundId = refund.id
  const payId = refund.payment_id
  const amountPaise = Number(refund.amount || 0)
  const amountDecimal = paiseToDecimal(amountPaise)
  if (!refundId || !payId || amountPaise <= 0) return { applied: false }

  if (refund.status !== 'processed') {
    await tx(async (db) => {
      const exists = await one(
        "SELECT id FROM payment_reconciliations WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='PendingRefund' AND external_ref=?",
        [cfg.providerAccountId, cfg.mode, refundId],
        db,
      )
      if (exists) return
      await query(
        `INSERT INTO payment_reconciliations(
          business_id,invoice_id,event_kind,provider,provider_account_id,provider_mode,
          provider_payment_id,provider_refund_id,external_ref,amount,status,summary,details
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          b,
          invoiceId,
          'PendingRefund',
          'razorpay',
          cfg.providerAccountId,
          cfg.mode,
          payId,
          refundId,
          refundId,
          amountDecimal,
          'Pending',
          `Refund ${refundId} (${amountDecimal} INR) on payment ${payId} is ${refund.status || 'pending'}.`,
          JSON.stringify({ verificationSource, status: refund.status }),
        ],
        db,
      )
    })
    return { applied: false, status: refund.status }
  }

  return tx(async (db) => {
    const dup = await one(
      "SELECT id FROM payment_reconciliations WHERE provider='razorpay' AND provider_account_id=? AND provider_mode=? AND event_kind='Refund' AND external_ref=?",
      [cfg.providerAccountId, cfg.mode, refundId],
      db,
    )
    if (dup) return { applied: false, duplicate: true }

    return recordProviderRefundReversal(db, b, invoiceId, {
      providerAccountId: cfg.providerAccountId,
      providerMode: cfg.mode,
      providerPaymentId: payId,
      providerRefundId: refundId,
      refundAmount: amountDecimal,
      verificationSource,
    })
  })
}

async function reconcilePaymentLinkPayments(b, invoiceId, cfg, client, plink, verificationSource) {
  for (const entry of paymentEntries(plink)) {
    const payId = entry?.payment_id || entry?.id
    if (!payId) continue
    const payment = await fetchBoundPayment(client, payId)
    if (payment.status === 'captured' || payment.status === 'refunded') {
      await applyVerifiedCapturedPayment({
        b,
        invoiceId,
        cfg,
        payment,
        plinkId: plink.id,
        verificationSource,
      })
      if (Number(payment.amount_refunded || 0) > 0 || payment.status === 'refunded') {
        await syncPaymentRefunds(b, invoiceId, cfg, client, payment, verificationSource)
      }
    } else if (payment.status === 'failed') {
      await tx((db) =>
        recordPaymentFailedAttempt(db, b, invoiceId, {
          providerAccountId: cfg.providerAccountId,
          providerMode: cfg.mode,
          providerPaymentId: payment.id,
          amount: paiseToDecimal(payment.amount || 0),
          reason: payment.error_description || payment.error_code || 'Payment failed',
          verificationSource,
        }),
      )
    }
  }
}

export async function syncInvoicePayments(b, invoiceId) {
  const cfg = await assertWorkspaceAuthorized(b)
  assertConfiguredAndReady(cfg)
  const client = getClient(cfg)

  return exclusive(`duespilot:sync:${b}:${invoiceId}`, async () => {
    await recoverUncertainOperations(b, invoiceId, cfg, client)
    const links = await query(
      'SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? ORDER BY id DESC LIMIT 10',
      [b, invoiceId, cfg.providerAccountId, cfg.mode],
    )
    for (const row of links) {
      const remote = await fetchBoundLink(client, row)
      await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, remote)
      await reconcilePaymentLinkPayments(b, invoiceId, cfg, client, remote, 'Razorpay Poll')
    }
    const existingPayments = await query(
      "SELECT DISTINCT provider_payment_id FROM payments WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND payment_source='Razorpay' AND provider_payment_id IS NOT NULL",
      [b, invoiceId, cfg.providerAccountId, cfg.mode],
    )
    for (const p of existingPayments) {
      const remotePay = await fetchBoundPayment(client, p.provider_payment_id)
      if (Number(remotePay.amount_refunded || 0) > 0 || remotePay.status === 'refunded') {
        await syncPaymentRefunds(b, invoiceId, cfg, client, remotePay, 'Razorpay Poll')
      }
    }
    await query('UPDATE payment_settings SET last_reconciled_at=UTC_TIMESTAMP() WHERE business_id=?', [
      b,
    ])
    const inv = await loadInvoice(b, invoiceId)
    const linkData = await listInvoicePaymentLinks(b, invoiceId)
    return { invoice: inv, ...linkData }
  })
}

async function resolveInvoiceForWebhookPayload(cfg, payload) {
  const plinkEntity = payload?.payload?.payment_link?.entity
  const paymentEntity = payload?.payload?.payment?.entity
  const refundEntity = payload?.payload?.refund?.entity
  const disputeEntity = payload?.payload?.dispute?.entity

  const plinkId = plinkEntity?.id || paymentEntity?.notes?.payment_link_id || null
  const refId =
    plinkEntity?.reference_id || paymentEntity?.notes?.reference_id || null

  if (plinkId) {
    const link = await one(
      'SELECT * FROM payment_links WHERE provider_account_id=? AND provider_mode=? AND provider_payment_link_id=? AND business_id=?',
      [cfg.providerAccountId, cfg.mode, plinkId, cfg.workspaceId],
    )
    if (link) return { b: link.business_id, invoiceId: link.invoice_id, link }
  }
  if (refId) {
    const link = await one(
      'SELECT * FROM payment_links WHERE reference_id=? AND business_id=? AND provider_account_id=? AND provider_mode=?',
      [refId, cfg.workspaceId, cfg.providerAccountId, cfg.mode],
    )
    if (link) return { b: link.business_id, invoiceId: link.invoice_id, link }
  }

  const targetPayId = refundEntity?.payment_id || disputeEntity?.payment_id || paymentEntity?.id
  if (targetPayId) {
    const payRow = await one(
      'SELECT business_id,invoice_id FROM payments WHERE business_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=?',
      [cfg.workspaceId, cfg.providerAccountId, cfg.mode, targetPayId],
    )
    if (payRow) return { b: payRow.business_id, invoiceId: payRow.invoice_id, link: null }
  }

  return null
}

export async function processWebhookEvent(eventRowId) {
  const eventRow = await one('SELECT * FROM payment_webhook_events WHERE id=?', [eventRowId])
  if (!eventRow || eventRow.processing_status === 'Processed') return { ok: true }
  const cfg = readRazorpayConfig()
  const payload =
    typeof eventRow.payload === 'string' ? JSON.parse(eventRow.payload) : eventRow.payload
  const eventType = eventRow.event_type

  try {
    assertConfiguredAndReady(cfg)
    requireThat(
      eventRow.signature_verified && eventRow.business_id === cfg.workspaceId &&
        eventRow.provider_mode === cfg.mode &&
        (!cfg.expectedAccountId || eventRow.provider_account_id === cfg.expectedAccountId),
      403,
      'Webhook is outside the configured merchant or environment.',
    )
    const client = getClient(cfg)
    const target = await resolveInvoiceForWebhookPayload(cfg, payload)
    if (!target) {
      await query(
        "UPDATE payment_webhook_events SET processing_status='Ignored',processed_at=UTC_TIMESTAMP(),error_message='No matching DuesPilot invoice link.' WHERE id=?",
        [eventRowId],
      )
      return { ok: true, ignored: true }
    }

    const { b, invoiceId, link } = target
    await query('UPDATE payment_webhook_events SET business_id=? WHERE id=?', [b, eventRowId])

    const plinkEntity = payload?.payload?.payment_link?.entity
    const paymentEntity = payload?.payload?.payment?.entity
    const refundEntity = payload?.payload?.refund?.entity
    const disputeEntity = payload?.payload?.dispute?.entity

    if (
      eventType === 'payment_link.paid' ||
      eventType === 'payment_link.partially_paid' ||
      eventType === 'payment_link.cancelled' ||
      eventType === 'payment_link.expired'
    ) {
      if (link) {
        requireThat(!plinkEntity?.id || plinkEntity.id === link.provider_payment_link_id, 409, 'Webhook link mismatch.')
        const remoteLink = await fetchBoundLink(client, link)
        await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, remoteLink)
        await reconcilePaymentLinkPayments(
          b,
          invoiceId,
          cfg,
          client,
          remoteLink,
          'Razorpay Webhook',
        )
      }
    }

    if (eventType === 'payment.captured' || eventType === 'payment.failed') {
      const payId = paymentEntity?.id
      if (payId) {
        const remotePay = await fetchBoundPayment(client, payId)
        if (remotePay.status === 'captured') {
          if (!link) {
            // A payment already recorded for this workspace can arrive again without its link.
            requireThat(await one(
              'SELECT id FROM payments WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=?',
              [b, invoiceId, cfg.providerAccountId, cfg.mode, payId],
            ), 409, 'No recorded link for this payment.')
          } else {
            requireThat(hasPayment(await fetchBoundLink(client, link), payId), 409, 'Payment not yet listed on this link.')
          }
          await applyVerifiedCapturedPayment({
            b,
            invoiceId,
            cfg,
            payment: remotePay,
            plinkId: link?.provider_payment_link_id || null,
            verificationSource: 'Razorpay Webhook',
          })
        } else if (remotePay.status === 'failed' || eventType === 'payment.failed') {
          await tx((db) =>
            recordPaymentFailedAttempt(db, b, invoiceId, {
              providerAccountId: cfg.providerAccountId,
              providerMode: cfg.mode,
              providerPaymentId: remotePay.id,
              amount: paiseToDecimal(remotePay.amount || 0),
              reason: remotePay.error_description || remotePay.error_code || 'Payment failed',
              verificationSource: 'Razorpay Webhook',
            }),
          )
        }
      }
    }

    if (eventType === 'refund.created' || eventType === 'refund.processed') {
      const refundId = refundEntity?.id
      const payId = refundEntity?.payment_id
      if (refundId && payId) {
        const remoteRefund = client.refunds?.fetch
          ? await client.refunds.fetch(refundId, { payment_id: payId })
          : await client.payments.fetchRefund(payId, refundId)
        await applyVerifiedRefund({
          b,
          invoiceId,
          cfg,
          refund: remoteRefund,
          verificationSource: 'Razorpay Webhook',
        })
      }
    }

    if (eventType.startsWith('payment.dispute.')) {
      const disputeId = disputeEntity?.id
      const remoteDispute =
        disputeId && client.disputes?.fetch
          ? await client.disputes.fetch(disputeId)
          : disputeEntity
      if (remoteDispute?.id) {
        await tx((db) =>
          recordProviderDisputeUpdate(db, b, invoiceId, {
            providerAccountId: cfg.providerAccountId,
            providerMode: cfg.mode,
            dispute: remoteDispute,
            eventType,
            amountDecimal: paiseToDecimal(remoteDispute.amount || 0),
            verificationSource: 'Razorpay Webhook',
          }),
        )
      }
    }

    await query(
      "UPDATE payment_webhook_events SET processing_status='Processed',processed_at=UTC_TIMESTAMP(),error_message='' WHERE id=?",
      [eventRowId],
    )
    await query('UPDATE payment_settings SET last_reconciled_at=UTC_TIMESTAMP() WHERE business_id=?', [
      b,
    ])
    return { ok: true }
  } catch (err) {
    const attempts = Number(eventRow.attempts || 0) + 1
    const backoffSeconds = Math.min(3600, 30 * 2 ** Math.min(attempts, 6))
    await query(
      "UPDATE payment_webhook_events SET processing_status=?,attempts=?,next_retry_at=DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND),error_message=? WHERE id=?",
      [
        attempts >= 8 ? 'DeadLetter' : 'Failed',
        attempts,
        backoffSeconds,
        sanitizeError(err, cfg),
        eventRowId,
      ],
    )
    return { ok: false, error: sanitizeError(err, cfg) }
  }
}

export async function ingestWebhookEvent(rawBody, headers = {}) {
  const cfg = readRazorpayConfig()
  if (!cfg.webhookEnabled) {
    throw fail(503, 'Razorpay webhooks are disabled (API polling mode active).')
  }
  const signature = headers['x-razorpay-signature'] || headers['X-Razorpay-Signature'] || ''
  if (!cfg.webhookSecret) {
    throw fail(503, 'Webhook secret is not configured.')
  }
  if (!verifyWebhookSignature(rawBody, signature, cfg.webhookSecret)) {
    throw fail(400, 'Invalid Razorpay webhook signature.')
  }

  let payload
  try {
    payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody))
  } catch {
    throw fail(400, 'Malformed webhook JSON payload.')
  }

  const incomingAccountId = String(payload?.account_id || '').trim()
  if (cfg.expectedAccountId && incomingAccountId !== cfg.expectedAccountId) {
    throw fail(403, 'Webhook account_id does not match configured Razorpay merchant account.')
  }

  const deliveryHash = createHash('sha256')
    .update(Buffer.isBuffer(rawBody) ? rawBody : String(rawBody))
    .digest('hex')
  const rawEventId = headers['x-razorpay-event-id'] || headers['X-Razorpay-Event-Id'] || null
  const eventType = String(payload?.event || 'unknown').slice(0, 64)
  const payloadAccount = incomingAccountId || cfg.providerAccountId

  let eventRowId = null
  try {
    const res = await query(
      `INSERT INTO payment_webhook_events(
        business_id,provider,provider_account_id,provider_mode,event_id,delivery_hash,
        event_type,signature_verified,payload,processing_status
      ) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [
        cfg.workspaceId,
        'razorpay',
        payloadAccount,
        cfg.mode,
        rawEventId ? String(rawEventId).slice(0, 96) : null,
        deliveryHash,
        eventType,
        1,
        JSON.stringify(payload),
        'Received',
      ],
    )
    eventRowId = res.insertId
  } catch (err) {
    if (err?.code === 'ER_DUP_ENTRY') {
      await query('UPDATE payment_settings SET last_webhook_at=UTC_TIMESTAMP() WHERE business_id=?', [
        cfg.workspaceId,
      ])
      return { accepted: true, duplicate: true }
    }
    throw err
  }

  await ensurePaymentSettingsRow(cfg.workspaceId)
  await query('UPDATE payment_settings SET last_webhook_at=UTC_TIMESTAMP() WHERE business_id=?', [
    cfg.workspaceId,
  ])

  const result = await processWebhookEvent(eventRowId)
  return { accepted: true, duplicate: false, eventId: eventRowId, processed: result.ok }
}

function receiptSigningKey(cfg = readRazorpayConfig()) {
  const secret = String(env.SESSION_SECRET || cfg.keySecret || '').trim()
  if (!secret) throw fail(500, 'Receipt verification secret unavailable.')
  return createHash('sha256').update(`duespilot-receipt:${secret}`).digest()
}

export function issueReceiptToken(payload, cfg = readRazorpayConfig()) {
  const body = {
    b: Number(payload.b),
    invId: Number(payload.invId),
    linkId: String(payload.linkId || ''),
    payId: String(payload.payId || ''),
    mode: String(payload.mode || cfg.mode),
    exp: Number(payload.exp || Date.now() + 24 * 60 * 60 * 1000),
  }
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url')
  const sig = createHmac('sha256', receiptSigningKey(cfg)).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

export function verifyReceiptToken(token, cfg = readRazorpayConfig()) {
  const raw = String(token || '').trim()
  const dot = raw.indexOf('.')
  if (dot <= 0) return null
  const encoded = raw.slice(0, dot)
  const sig = raw.slice(dot + 1)
  if (!encoded || !sig) return null
  let expectedSig
  try {
    expectedSig = createHmac('sha256', receiptSigningKey(cfg)).update(encoded).digest('base64url')
  } catch {
    return null
  }
  const a = Buffer.from(expectedSig, 'utf8')
  const b = Buffer.from(sig, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!parsed || !parsed.invId || !parsed.linkId || !parsed.payId || Number(parsed.exp) <= Date.now()) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function buildPublicReceiptPayload(cfg, linkRow, inv, remotePay, verificationMethod, receiptToken) {
  const isTest = Boolean(cfg.mode === 'test' || inv.is_test || linkRow.is_test)
  const rawStatus = String(remotePay?.status || '').toLowerCase()
  const isSettled = Number(inv.outstanding || 0) <= 0
  const base = {
    businessName: linkRow.business_name,
    invoiceNumber: linkRow.invoice_number,
    invoiceTotal: inv.total,
    paymentId: remotePay?.id || linkRow.provider_payment_id || '',
    paymentLinkId: linkRow.provider_payment_link_id,
    amountPaid: remotePay?.amount != null ? paiseToDecimal(remotePay.amount) : linkRow.amount,
    remainingBalance: inv.outstanding,
    currency: 'INR',
    method: `Razorpay (${String(remotePay?.method || 'online').toUpperCase()})`,
    paidOn: formatIsoDateInTz(remotePay?.created_at),
    verificationMethod,
    isTest,
    isTranche: Boolean(linkRow.is_tranche),
    webhookEnabled: cfg.webhookEnabled,
    pollingEnabled: cfg.pollingEnabled,
    pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
    receiptToken,
  }

  if (rawStatus === 'captured') {
    return {
      ...base,
      verified: true,
      status: isSettled ? 'paid' : 'partially_paid',
      message: isTest
        ? 'Your Razorpay test payment has been successfully verified.'
        : 'Your Razorpay payment has been successfully verified.',
    }
  }
  if (rawStatus === 'refunded') {
    return {
      ...base,
      verified: true,
      status: 'refunded',
      message: 'This Razorpay payment has been refunded.',
    }
  }
  if (rawStatus === 'failed') {
    return {
      ...base,
      verified: false,
      status: 'failed',
      failureReason: sanitizeError(
        {
          description:
            remotePay.error_description || remotePay.error_reason || remotePay.error_code || 'Payment failed.',
        },
        cfg,
      ),
      message: 'Razorpay confirmed this payment attempt did not succeed.',
    }
  }
  return {
    ...base,
    verified: false,
    pending: true,
    status: 'pending',
    message: 'We are verifying your payment with Razorpay. Please do not pay again.',
  }
}

export async function getReceiptStatusByToken(token) {
  const cfg = readRazorpayConfig()
  const baseFlags = {
    webhookEnabled: cfg.webhookEnabled,
    pollingEnabled: cfg.pollingEnabled,
    pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
  }
  if (!cfg.enabled || !cfg.keyId || !cfg.keySecret || cfg.modeMismatch) {
    return {
      verified: false,
      status: 'unverified',
      webhookEnabled: cfg.webhookEnabled,
      pollingEnabled: cfg.pollingEnabled,
      pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
      message: 'Payment verification service is not enabled right now.',
    }
  }
  const parsed = verifyReceiptToken(token, cfg)
  if (!parsed || Number(parsed.b) !== cfg.workspaceId || parsed.mode !== cfg.mode) {
    return {
      verified: false,
      status: 'unverified',
      webhookEnabled: cfg.webhookEnabled,
      pollingEnabled: cfg.pollingEnabled,
      pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
      message: 'Payment receipt link is invalid or expired.',
    }
  }
  const linkRow = await one(
    'SELECT l.*, b.name business_name, i.number invoice_number FROM payment_links l JOIN businesses b ON b.id=l.business_id JOIN invoices i ON i.id=l.invoice_id WHERE l.business_id=? AND l.invoice_id=? AND l.provider_payment_link_id=?',
    [cfg.workspaceId, parsed.invId, parsed.linkId],
  )
  if (!linkRow) {
    return {
      verified: false,
      status: 'not_found',
      webhookEnabled: cfg.webhookEnabled,
      pollingEnabled: cfg.pollingEnabled,
      pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
      message: 'Payment reference was not recognized.',
    }
  }

  const existingPay = await one(
    "SELECT id, amount, method, paid_on, verification_source, provider_payment_id FROM payments WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND provider_payment_id=? AND status='Verified'",
    [cfg.workspaceId, linkRow.invoice_id, cfg.providerAccountId, cfg.mode, parsed.payId],
  )
  if (existingPay) {
    const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
    const isSettled = Number(inv.outstanding || 0) <= 0
    const isTest = Boolean(cfg.mode === 'test' || inv.is_test || linkRow.is_test)
    return {
      verified: true,
      status: isSettled ? 'paid' : 'partially_paid',
      businessName: linkRow.business_name,
      invoiceNumber: linkRow.invoice_number,
      invoiceTotal: inv.total,
      paymentId: existingPay.provider_payment_id,
      paymentLinkId: linkRow.provider_payment_link_id,
      amountPaid: String(existingPay.amount),
      remainingBalance: inv.outstanding,
      currency: 'INR',
      method: existingPay.method,
      paidOn: String(existingPay.paid_on || today()).slice(0, 10),
      verificationMethod: existingPay.verification_source || 'Razorpay API Polling',
      isTest,
      isTranche: Boolean(linkRow.is_tranche),
      webhookEnabled: cfg.webhookEnabled,
      pollingEnabled: cfg.pollingEnabled,
      pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
      receiptToken: token,
      message: isTest
        ? 'Your Razorpay test payment has been successfully verified.'
        : 'Your Razorpay payment has been successfully verified.',
    }
  }

  let remoteLink, remotePay
  try {
    const client = getClient(cfg)
    remoteLink = await client.paymentLink.fetch(parsed.linkId)
    remotePay = await client.payments.fetch(parsed.payId)
  } catch {
    const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
    return buildPublicReceiptPayload(
      cfg,
      linkRow,
      inv,
      { id: parsed.payId, status: 'authorized', amount: null, method: 'online', created_at: null },
      'Razorpay API Status Check',
      token,
    )
  }
  await upsertPaymentLinkRecord(undefined, cfg.workspaceId, linkRow.invoice_id, cfg, remoteLink)

  if (remotePay.status === 'captured') {
    if (!hasPayment(remoteLink, remotePay.id)) {
      return { verified: false, status: 'unverified', ...baseFlags, message: 'Payment is not listed on this payment link.' }
    }
    await applyVerifiedCapturedPayment({
      b: cfg.workspaceId,
      invoiceId: linkRow.invoice_id,
      cfg,
      payment: remotePay,
      plinkId: parsed.linkId,
      verificationSource: 'Razorpay API Poll',
    })
  } else if (remotePay.status === 'failed') {
    await tx((db) =>
      recordPaymentFailedAttempt(db, cfg.workspaceId, linkRow.invoice_id, {
        providerAccountId: cfg.providerAccountId,
        providerMode: cfg.mode,
        providerPaymentId: remotePay.id,
        amount: paiseToDecimal(remotePay.amount || 0),
        reason: remotePay.error_description || remotePay.error_code || 'Payment failed',
        verificationSource: 'Razorpay API Poll',
      }),
    )
  }

  const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
  return buildPublicReceiptPayload(
    cfg,
    linkRow,
    inv,
    remotePay,
    remotePay.status === 'captured' ? 'Razorpay API Poll' : 'Razorpay API Status Check',
    token,
  )
}

export async function verifyAndRecordCallback(params = {}) {
  const scopedToken = String(params.receipt || params.token || '').trim()
  if (scopedToken && !params.razorpay_signature) {
    return getReceiptStatusByToken(scopedToken)
  }

  const cfg = readRazorpayConfig()
  const baseFlags = {
    webhookEnabled: cfg.webhookEnabled,
    pollingEnabled: cfg.pollingEnabled,
    pollingIntervalSeconds: cfg.reconcileIntervalSeconds,
  }
  if (!cfg.enabled || !cfg.keyId || !cfg.keySecret || !verifyCallbackSignature(params, cfg.keySecret)) {
    return {
      verified: false,
      status: 'unverified',
      ...baseFlags,
      message: 'Payment callback parameters could not be verified.',
    }
  }

  const plinkId = String(params.razorpay_payment_link_id || '')
  const refId = String(params.razorpay_payment_link_reference_id || '')
  const paymentId = String(params.razorpay_payment_id || '')

  const linkRow = await one(
    'SELECT l.*, b.name business_name, i.number invoice_number FROM payment_links l JOIN businesses b ON b.id=l.business_id JOIN invoices i ON i.id=l.invoice_id WHERE l.business_id=? AND l.provider_payment_link_id=? AND (? = "" OR l.reference_id=?)',
    [cfg.workspaceId, plinkId, refId, refId],
  )
  if (!linkRow) {
    return {
      verified: false,
      status: 'not_found',
      ...baseFlags,
      message: 'Payment reference was not recognized.',
    }
  }

  const receiptToken = issueReceiptToken(
    {
      b: cfg.workspaceId,
      invId: linkRow.invoice_id,
      linkId: plinkId,
      payId: paymentId,
      mode: cfg.mode,
    },
    cfg,
  )
  let remoteLink, remotePay
  try {
    const client = getClient(cfg)
    remoteLink = await client.paymentLink.fetch(plinkId)
    remotePay = await fetchBoundPayment(client, paymentId)
  } catch {
    const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
    return buildPublicReceiptPayload(
      cfg,
      linkRow,
      inv,
      { id: paymentId, status: 'authorized', amount: null, method: 'online', created_at: null },
      'Razorpay Callback',
      receiptToken,
    )
  }
  await upsertPaymentLinkRecord(undefined, cfg.workspaceId, linkRow.invoice_id, cfg, remoteLink)

  if (remotePay.status === 'captured') {
    if (!hasPayment(remoteLink, remotePay.id)) {
      const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
      return buildPublicReceiptPayload(
        cfg,
        linkRow,
        inv,
        { ...remotePay, status: 'authorized' },
        'Razorpay API Status Check',
        receiptToken,
      )
    }
    await applyVerifiedCapturedPayment({
      b: cfg.workspaceId,
      invoiceId: linkRow.invoice_id,
      cfg,
      payment: remotePay,
      plinkId,
      verificationSource: 'Razorpay Callback+API',
    })
  } else if (remotePay.status === 'failed') {
    await tx((db) =>
      recordPaymentFailedAttempt(db, cfg.workspaceId, linkRow.invoice_id, {
        providerAccountId: cfg.providerAccountId,
        providerMode: cfg.mode,
        providerPaymentId: remotePay.id,
        amount: paiseToDecimal(remotePay.amount || 0),
        reason: remotePay.error_description || remotePay.error_code || 'Payment failed',
        verificationSource: 'Razorpay Callback+API',
      }),
    )
  }

  const inv = await loadInvoice(cfg.workspaceId, linkRow.invoice_id)
  return buildPublicReceiptPayload(
    cfg,
    linkRow,
    inv,
    remotePay,
    remotePay.status === 'captured' ? 'Razorpay Callback+API' : 'Razorpay API Status Check',
    receiptToken,
  )
}

export async function reconcilePendingPayments(b) {
  const cfg = readRazorpayConfig()
  if (
    Number(b) !== cfg.workspaceId ||
    !cfg.enabled ||
    !cfg.keyId ||
    !cfg.keySecret ||
    cfg.modeMismatch
  ) {
    return { skipped: true }
  }
  try {
    return await exclusive(`duespilot:razorpay-poll:${b}`, async () => {
      const client = getClient(cfg)
      await ensurePaymentSettingsRow(b)
      await query(
        "UPDATE payment_settings SET last_poll_attempt_at=UTC_TIMESTAMP(),polling_status='Running' WHERE business_id=?",
        [b],
      )

      const openOps = await query(
        "SELECT DISTINCT invoice_id FROM payment_link_operations WHERE business_id=? AND status IN ('Pending','Uncertain')",
        [b],
      )
      for (const row of openOps) {
        await recoverUncertainOperations(b, row.invoice_id, cfg, client)
      }

      const retryEvents = await query(
        "SELECT id FROM payment_webhook_events WHERE (business_id=? OR business_id IS NULL) AND processing_status IN ('Received','Failed') AND (next_retry_at IS NULL OR next_retry_at<=UTC_TIMESTAMP()) ORDER BY id ASC LIMIT 20",
        [b],
      )
      for (const evt of retryEvents) {
        await processWebhookEvent(evt.id)
      }

      const envTestFilter = cfg.mode === 'test' ? '1' : '0'
      const activeLinks = await query(
        `SELECT l.invoice_id
         FROM payment_links l
         JOIN invoice_balances v ON v.id=l.invoice_id AND v.business_id=l.business_id
         JOIN businesses biz ON biz.id=v.business_id
         WHERE l.business_id=? AND l.provider_account_id=? AND l.provider_mode=? AND biz.demo=0 AND v.archived=0
           AND (${cfg.mode === 'test' ? '(v.is_test=1 OR l.is_test=1)' : `v.is_test=${envTestFilter}`})
           AND (
             l.status IN ('created','partially_paid')
             OR (l.status='paid' AND NOT EXISTS (
               SELECT 1 FROM payments p
               WHERE p.business_id=l.business_id AND p.invoice_id=l.invoice_id
                 AND p.provider_payment_link_id=l.provider_payment_link_id AND p.provider_mode=l.provider_mode
             ))
           )
         GROUP BY l.invoice_id
         ORDER BY MAX(l.id) DESC
         LIMIT 20`,
        [b, cfg.providerAccountId, cfg.mode],
      )
      const periodicSettledLinks = await query(
        `SELECT l.invoice_id
         FROM payment_links l
         JOIN invoice_balances v ON v.id=l.invoice_id AND v.business_id=l.business_id
         JOIN businesses biz ON biz.id=v.business_id
         WHERE l.business_id=? AND l.provider_account_id=? AND l.provider_mode=? AND biz.demo=0 AND v.archived=0
           AND (${cfg.mode === 'test' ? '(v.is_test=1 OR l.is_test=1)' : `v.is_test=${envTestFilter}`})
           AND l.status='paid'
           AND l.updated_at>DATE_SUB(UTC_TIMESTAMP(),INTERVAL 30 DAY)
           AND (l.last_synced_at IS NULL OR l.last_synced_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))
         GROUP BY l.invoice_id
         ORDER BY MAX(l.id) DESC
         LIMIT 5`,
        [b, cfg.providerAccountId, cfg.mode],
      )

      const targets = [
        ...new Set([...activeLinks, ...periodicSettledLinks].map((r) => r.invoice_id)),
      ]
      let hadError = ''
      for (const invId of targets) {
        try {
          await syncInvoicePayments(b, invId)
        } catch (err) {
          hadError = sanitizeError(err, cfg)
        }
      }

      await query(
        'UPDATE payment_settings SET last_reconciled_at=UTC_TIMESTAMP(),next_poll_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),polling_status=?,last_error=? WHERE business_id=?',
        [
          hadError ? Math.min(300, cfg.reconcileIntervalSeconds * 2) : cfg.reconcileIntervalSeconds,
          hadError ? 'Retry scheduled' : 'Active',
          hadError,
          b,
        ],
      )
      return { skipped: false, syncedInvoices: targets.length, error: hadError || null }
    })
  } catch (err) {
    if (err?.status === 409) return { skipped: true, concurrent: true }
    throw err
  }
}

export async function retireStaleCreatedLinks(b, invoiceId) {
  const cfg = readRazorpayConfig()
  if (Number(b) !== cfg.workspaceId || !cfg.enabled || !cfg.keyId || !cfg.keySecret || cfg.modeMismatch) {
    return
  }
  const client = getClient(cfg)
  const inv = await loadInvoice(b, invoiceId)
  const outstandingPaise = toPaise(inv.outstanding)
  const createdLinks = await query(
    "SELECT * FROM payment_links WHERE business_id=? AND invoice_id=? AND provider_account_id=? AND provider_mode=? AND status='created'",
    [b, invoiceId, cfg.providerAccountId, cfg.mode],
  )
  for (const row of createdLinks) {
    const remaining = Number(row.amount_paise) - Number(row.amount_paid_paise)
    if (outstandingPaise === 0 || remaining !== outstandingPaise) {
      try {
        const cancelled = await client.paymentLink.cancel(row.provider_payment_link_id)
        await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, cancelled)
        await activity(
          undefined,
          b,
          invoiceId,
          'cancel_payment_link',
          `Retired unused payment link ${row.provider_payment_link_id} after manual balance update.`,
        )
      } catch {
        const remote = await client.paymentLink.fetch(row.provider_payment_link_id).catch(() => null)
        if (remote) await upsertPaymentLinkRecord(undefined, b, invoiceId, cfg, remote)
      }
    }
  }
}
