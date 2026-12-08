import { createHash } from 'node:crypto'
import { GoogleGenAI } from '@google/genai'
import { env, query, one, fail, requireThat } from './db.js'

const MODEL_ALIASES = new Map([
  ['gemini 3.5 flash lite', 'gemini-3.5-flash-lite'],
  ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'],
  ['gemini 3.5 flash', 'gemini-3.5-flash'],
  ['gemini-3.5-flash', 'gemini-3.5-flash'],
  ['gemini 3.6 flash', 'gemini-3.6-flash'],
  ['gemini-3.6-flash', 'gemini-3.6-flash'],
  ['gemini 3.7 flash', 'gemini-3.7-flash'],
  ['gemini-3.7-flash', 'gemini-3.7-flash'],
  ['gemini 3.8 flash', 'gemini-3.8-flash'],
  ['gemini-3.8-flash', 'gemini-3.8-flash'],
  ['gemini 3.1 flash lite', 'gemini-3.1-flash-lite'],
  ['gemini-3.1-flash-lite', 'gemini-3.1-flash-lite'],
  ['gemini 2.5 flash lite', 'gemini-2.5-flash-lite'],
  ['gemini-2.5-flash-lite', 'gemini-2.5-flash-lite'],
  ['gemini 2.5 flash', 'gemini-2.5-flash'],
  ['gemini-2.5-flash', 'gemini-2.5-flash'],
  ['gemini 2.5 pro', 'gemini-2.5-pro'],
  ['gemini-2.5-pro', 'gemini-2.5-pro'],
])

export const DEFAULT_PRIMARY_MODEL = 'gemini-3.5-flash-lite'
export const DEFAULT_FALLBACK_MODEL = 'gemini-3.6-flash'

const aiWaiters = []
let activeAiCalls = 0
const aiCallTimes = []

function aiLimits() {
  const testMode = env.NODE_ENV === 'test'
  return {
    concurrency: Math.max(1, Number(env.AI_MAX_CONCURRENCY || (testMode ? 32 : 4))),
    queue: Math.max(1, Number(env.AI_MAX_QUEUE || (testMode ? 256 : 64))),
    workspaceDaily: Math.max(1, Number(env.AI_WORKSPACE_DAILY_LIMIT || (testMode ? 10000 : 240))),
    globalHourly: Math.max(1, Number(env.AI_GLOBAL_HOURLY_LIMIT || (testMode ? 100000 : 1000))),
  }
}

async function withAiSlot(task) {
  const { concurrency, queue, globalHourly } = aiLimits()
  const cutoff = Date.now() - 60 * 60 * 1000
  while (aiCallTimes[0] && aiCallTimes[0] < cutoff) aiCallTimes.shift()
  if (aiCallTimes.length >= globalHourly) {
    throw Object.assign(fail(429, 'Gemini provider usage limit reached for this server. Retry later.'), {
      httpStatus: 429,
      code: 'AI_GLOBAL_LIMIT',
      retryable: true,
      retryAfterSeconds: 60,
    })
  }
  if (activeAiCalls >= concurrency) {
    if (aiWaiters.length >= queue) {
      throw Object.assign(fail(429, 'Gemini request queue is full. Retry after the current work finishes.'), {
        httpStatus: 429,
        code: 'AI_QUEUE_FULL',
        retryable: true,
        retryAfterSeconds: 15,
      })
    }
    await new Promise((resolve) => aiWaiters.push(resolve))
  }
  activeAiCalls += 1
  aiCallTimes.push(Date.now())
  try {
    return await task()
  } finally {
    activeAiCalls -= 1
    aiWaiters.shift()?.()
  }
}

export function normalizeModelId(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  const withoutPrefix = s.replace(/^models\//i, '').trim()
  const alias = MODEL_ALIASES.get(withoutPrefix.toLowerCase())
  if (alias) return alias
  return withoutPrefix
}

export function validateModelFormat(modelId) {
  const m = String(modelId || '').trim()
  return /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(m) && !/\s/.test(m)
}

export function sanitizeAiText(raw) {
  let msg = String(raw || 'AI provider error')
  const key = String(env.GEMINI_API_KEY || '').trim()
  if (key && key.length >= 6) msg = msg.split(key).join('[redacted]')
  msg = msg.replace(/AIza[0-9A-Za-z_-]{16,}/g, '[redacted]')
  return msg.slice(0, 280)
}

export function readAiConfig() {
  const provider = String(env.AI_PROVIDER || 'gemini').trim().toLowerCase() || 'gemini'
  const apiKey = String(env.GEMINI_API_KEY || '').trim()
  const rawPrimary = String(env.GEMINI_MODEL || DEFAULT_PRIMARY_MODEL).trim()
  const rawFallback = String(env.GEMINI_FALLBACK_MODEL ?? DEFAULT_FALLBACK_MODEL).trim()
  const primaryModel = normalizeModelId(rawPrimary) || DEFAULT_PRIMARY_MODEL
  const fallbackModel = rawFallback ? normalizeModelId(rawFallback) : ''
  const maxInputTokens = Math.max(1000, Number(env.AI_MAX_INPUT_TOKENS || 12000))
  const maxOutputTokens = Math.max(256, Number(env.AI_MAX_OUTPUT_TOKENS || 1600))
  const circuitThreshold = Math.max(2, Number(env.AI_CIRCUIT_THRESHOLD || 3))
  const circuitCooldownSeconds = Math.max(15, Number(env.AI_CIRCUIT_COOLDOWN_SECONDS || 60))
  return {
    provider,
    configured: Boolean(apiKey),
    apiKey,
    rawPrimary,
    primaryModel,
    fallbackModel,
    maxInputTokens,
    maxOutputTokens,
    circuitThreshold,
    circuitCooldownSeconds,
  }
}

export function classifyAiError(err) {
  const rawMsg = String(err?.message || '')
  let parsedStatus = Number(err?.status || err?.statusCode || 0)
  let providerCode = String(err?.code || '')
  let providerMessage = rawMsg

  try {
    const j = JSON.parse(rawMsg)
    const inner = j?.error || j
    if (!parsedStatus && inner?.code) parsedStatus = Number(inner.code)
    if (inner?.status) providerCode = String(inner.status)
    if (inner?.message) providerMessage = String(inner.message)
  } catch {
    const codeMatch = rawMsg.match(/"code"\s*:\s*(\d{3})/)
    if (!parsedStatus && codeMatch) parsedStatus = Number(codeMatch[1])
  }

  const retryAfterRaw =
    err?.headers?.['retry-after'] ||
    err?.response?.headers?.get?.('retry-after') ||
    rawMsg.match(/retry[^\d]{0,12}(\d+)\s*s/i)?.[1]
  const retryAfterSeconds = retryAfterRaw ? Math.max(5, Math.min(300, Number(retryAfterRaw) || 30)) : 0

  const codeUpper = providerCode.toUpperCase()
  const isAbortTimeout =
    err?.name === 'AbortError' ||
    codeUpper === 'ABORT_ERR' ||
    /\baborted\b/i.test(rawMsg)
  const isNetwork =
    isAbortTimeout ||
    ['ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN'].includes(codeUpper) ||
    /fetch failed|timeout|timed out|network/i.test(rawMsg)

  const cleanMsg = sanitizeAiText(providerMessage || rawMsg)

  if (parsedStatus === 400 || codeUpper === 'INVALID_ARGUMENT') {
    return {
      httpStatus: 400,
      code: codeUpper || 'INVALID_ARGUMENT',
      kind: 'configuration',
      permanent: true,
      retryable: false,
      retryAfterSeconds: 0,
      message: `Gemini configuration or request error (HTTP 400): ${cleanMsg}`,
    }
  }
  if (parsedStatus === 401 || parsedStatus === 403 || codeUpper === 'PERMISSION_DENIED' || codeUpper === 'UNAUTHENTICATED') {
    return {
      httpStatus: parsedStatus === 401 ? 401 : 403,
      code: codeUpper || 'PERMISSION_DENIED',
      kind: 'auth',
      permanent: true,
      retryable: false,
      retryAfterSeconds: 0,
      message: `Gemini API authentication/permission error (HTTP ${parsedStatus || 403}): ${cleanMsg}`,
    }
  }
  if (parsedStatus === 404 || codeUpper === 'NOT_FOUND') {
    return {
      httpStatus: 404,
      code: codeUpper || 'NOT_FOUND',
      kind: 'model_unavailable',
      permanent: true,
      retryable: false,
      retryAfterSeconds: 0,
      message: `Gemini model not found or unsupported (HTTP 404): ${cleanMsg}`,
    }
  }
  if (parsedStatus === 429 || codeUpper === 'RESOURCE_EXHAUSTED') {
    return {
      httpStatus: 429,
      code: codeUpper || 'RESOURCE_EXHAUSTED',
      kind: 'rate_limit',
      permanent: false,
      retryable: true,
      retryAfterSeconds: retryAfterSeconds || 45,
      message: `Gemini quota or rate limit reached (HTTP 429): ${cleanMsg}`,
    }
  }
  if (parsedStatus === 500 || parsedStatus === 502 || parsedStatus === 503 || parsedStatus === 504 || codeUpper === 'UNAVAILABLE' || codeUpper === 'DEADLINE_EXCEEDED') {
    return {
      httpStatus: parsedStatus === 504 ? 504 : 503,
      code: codeUpper || (parsedStatus === 504 ? 'DEADLINE_EXCEEDED' : 'UNAVAILABLE'),
      kind: 'provider_unavailable',
      permanent: false,
      retryable: true,
      retryAfterSeconds: retryAfterSeconds || 20,
      message: `Gemini temporary service issue (HTTP ${parsedStatus || 503}): ${cleanMsg}`,
    }
  }
  if (isNetwork) {
    return {
      httpStatus: isAbortTimeout ? 504 : 503,
      code: codeUpper || (isAbortTimeout ? 'DEADLINE_EXCEEDED' : 'NETWORK_ERROR'),
      kind: 'network',
      permanent: false,
      retryable: true,
      retryAfterSeconds: 15,
      message: `Gemini network timeout or connectivity error: ${cleanMsg}`,
    }
  }
  return {
    httpStatus: parsedStatus >= 400 && parsedStatus < 600 ? parsedStatus : 502,
    code: codeUpper || 'PROVIDER_ERROR',
    kind: 'provider_error',
    permanent: false,
    retryable: true,
    retryAfterSeconds: 20,
    message: `Gemini request failed${parsedStatus ? ` (HTTP ${parsedStatus})` : ''}: ${cleanMsg}`,
  }
}

export function createGeminiClient(cfg = readAiConfig()) {
  if (!cfg.configured) {
    throw Object.assign(
      fail(503, 'Gemini is disconnected. Set GEMINI_API_KEY in backend/.env and restart.'),
      { httpStatus: 503, code: 'API_KEY_MISSING', kind: 'configuration', permanent: true, retryable: false },
    )
  }
  return new GoogleGenAI({ apiKey: cfg.apiKey, httpOptions: { timeout: Math.max(15000, Number(env.AI_REQUEST_TIMEOUT_MS || 45000)) } })
}

let customClientFactory = null
export function setAiClientFactory(fn) {
  customClientFactory = fn || null
}

function getAiClient(cfg) {
  if (customClientFactory) return customClientFactory(cfg)
  return createGeminiClient(cfg)
}

export async function logAiRequest({
  businessId,
  invoiceId = null,
  runId = null,
  provider = 'gemini',
  model = '',
  operation = 'agent_turn',
  processingSource = 'AI',
  status = 'Success',
  httpStatus = 200,
  errorCode = '',
  errorMessage = '',
  inputTokens = 0,
  outputTokens = 0,
  cachedTokens = 0,
  durationMs = 0,
}) {
  if (!businessId) return
  await query(
    `INSERT INTO ai_requests(
      business_id,invoice_id,run_id,provider,model,operation,processing_source,
      status,http_status,error_code,error_message,input_tokens,output_tokens,cached_tokens,duration_ms
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      businessId,
      invoiceId,
      runId,
      provider,
      String(model || '').slice(0, 80),
      String(operation || '').slice(0, 48),
      String(processingSource || 'AI').slice(0, 24),
      String(status || 'Success').slice(0, 24),
      httpStatus || null,
      String(errorCode || '').slice(0, 64),
      sanitizeAiText(errorMessage || '').slice(0, 300),
      Math.max(0, Number(inputTokens) || 0),
      Math.max(0, Number(outputTokens) || 0),
      Math.max(0, Number(cachedTokens) || 0),
      Math.max(0, Math.round(Number(durationMs) || 0)),
    ],
  ).catch(() => {})
}

export async function recordDeterministicOp(businessId, invoiceId, operation, processingSource = 'Deterministic') {
  return logAiRequest({
    businessId,
    invoiceId,
    provider: 'deterministic',
    model: 'rule-template',
    operation,
    processingSource,
    status: 'Avoided',
    httpStatus: 200,
  })
}

export async function resolveModelsForWorkspace(businessId) {
  const cfg = readAiConfig()
  const row = businessId
    ? await one(
        'SELECT ai_primary_model,ai_fallback_model,ai_needs_attention,ai_circuit_open_until,ai_consecutive_failures FROM business_settings WHERE business_id=?',
        [businessId],
      )
    : null
  const envRaw = String(env.GEMINI_MODEL || '').trim()
  const primary = envRaw ? normalizeModelId(envRaw) : normalizeModelId(row?.ai_primary_model || DEFAULT_PRIMARY_MODEL)
  const fallback = cfg.fallbackModel || normalizeModelId(row?.ai_fallback_model || DEFAULT_FALLBACK_MODEL)
  return {
    cfg,
    primaryModel: primary || DEFAULT_PRIMARY_MODEL,
    fallbackModel: fallback && fallback !== primary ? fallback : '',
    rawConfiguredModel: envRaw || row?.ai_primary_model || DEFAULT_PRIMARY_MODEL,
    state: row,
  }
}

export async function callGeminiWithGuards({
  businessId,
  invoiceId = null,
  runId = null,
  operation = 'agent_turn',
  contents,
  config = {},
  modelOverride = '',
  allowFallback = true,
  ignoreCircuit = false,
}) {
  const { cfg, primaryModel, fallbackModel, rawConfiguredModel, state } =
    await resolveModelsForWorkspace(businessId)
  if (businessId) {
    const usage = await one(
      'SELECT COUNT(*) n FROM ai_requests WHERE business_id=? AND created_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY',
      [businessId],
    )
    requireThat(
      Number(usage?.n || 0) < aiLimits().workspaceDaily,
      429,
      'This workspace has reached its daily Gemini request budget. Retry tomorrow or ask the owner to adjust the limit.',
    )
  }
  const activePrimary = modelOverride ? normalizeModelId(modelOverride) : primaryModel

  if (!validateModelFormat(rawConfiguredModel) && !modelOverride && !validateModelFormat(activePrimary)) {
    const errInfo = {
      httpStatus: 400,
      code: 'INVALID_ARGUMENT',
      kind: 'configuration',
      permanent: true,
      retryable: false,
      message: `Invalid GEMINI_MODEL "${rawConfiguredModel}". Use an exact API model ID such as gemini-3.5-flash-lite.`,
    }
    await logAiRequest({
      businessId,
      invoiceId,
      runId,
      model: rawConfiguredModel,
      operation,
      status: 'Failed',
      httpStatus: 400,
      errorCode: 'INVALID_ARGUMENT',
      errorMessage: errInfo.message,
    })
    if (businessId) {
      await query(
        'UPDATE business_settings SET ai_needs_attention=1,ai_last_error=? WHERE business_id=?',
        [errInfo.message.slice(0, 300), businessId],
      ).catch(() => {})
    }
    throw Object.assign(fail(400, errInfo.message), errInfo)
  }

  if (!ignoreCircuit && state) {
    if (state.ai_needs_attention) {
      throw Object.assign(
        fail(400, state.ai_last_error || 'AI configuration requires attention. Fix model/API key and run Test AI Connection.'),
        { httpStatus: 400, code: 'CONFIG_ATTENTION_REQUIRED', permanent: true, retryable: false },
      )
    }
    if (state.ai_circuit_open_until && Date.parse(String(state.ai_circuit_open_until).replace(' ', 'T') + 'Z') > Date.now()) {
      throw Object.assign(
        fail(503, `Gemini circuit breaker paused temporarily until ${state.ai_circuit_open_until} UTC after repeated provider failures.`),
        { httpStatus: 503, code: 'CIRCUIT_OPEN', permanent: false, retryable: true, retryAfterSeconds: 30 },
      )
    }
  }

  const client = getAiClient(cfg)
  const candidates = [activePrimary]
  if (allowFallback && fallbackModel && fallbackModel !== activePrimary && validateModelFormat(fallbackModel)) {
    candidates.push(fallbackModel)
  }

  let lastClassified = null
  for (let idx = 0; idx < candidates.length; idx++) {
    const m = candidates[idx]
    const started = Date.now()
    try {
      const mergedConfig = {
        ...config,
        ...(config.maxOutputTokens ? {} : { maxOutputTokens: cfg.maxOutputTokens }),
      }
      const response = await withAiSlot(() =>
        client.models.generateContent({
          model: m,
          contents,
          config: mergedConfig,
        }),
      )
      const durationMs = Date.now() - started
      const usage = response?.usageMetadata || {}
      await logAiRequest({
        businessId,
        invoiceId,
        runId,
        model: m,
        operation,
        status: 'Success',
        httpStatus: 200,
        inputTokens: usage.promptTokenCount || 0,
        outputTokens: usage.candidatesTokenCount || 0,
        cachedTokens: usage.cachedContentTokenCount || 0,
        durationMs,
      })
      if (businessId) {
        await query(
          "UPDATE business_settings SET ai_needs_attention=0,ai_consecutive_failures=0,ai_circuit_open_until=NULL,ai_last_error='',ai_last_success_at=UTC_TIMESTAMP() WHERE business_id=?",
          [businessId],
        ).catch(() => {})
      }
      return { response, model: m, usage }
    } catch (err) {
      const durationMs = Date.now() - started
      const classified = classifyAiError(err)
      lastClassified = classified
      await logAiRequest({
        businessId,
        invoiceId,
        runId,
        model: m,
        operation,
        status: classified.httpStatus === 429 ? 'RateLimited' : 'Failed',
        httpStatus: classified.httpStatus,
        errorCode: classified.code,
        errorMessage: classified.message,
        durationMs,
      })

      // Only try fallback model for temporary model overload (503/504) or single-model 404; never bypass shared 429 quota or bad request payload
      const canFallback =
        idx === 0 &&
        candidates.length > 1 &&
        (classified.httpStatus === 503 || classified.httpStatus === 504 || classified.httpStatus === 404)
      if (canFallback) continue

      if (businessId) {
        if (classified.permanent && classified.httpStatus !== 404) {
          await query(
            'UPDATE business_settings SET ai_needs_attention=1,ai_last_error=? WHERE business_id=?',
            [classified.message.slice(0, 300), businessId],
          ).catch(() => {})
        } else {
          const prevFails = Number(state?.ai_consecutive_failures || 0) + 1
          const openCircuit = prevFails >= cfg.circuitThreshold
          await query(
            `UPDATE business_settings
             SET ai_consecutive_failures=?,
                 ai_last_error=?,
                 ai_needs_attention=?,
                 ai_circuit_open_until=${openCircuit ? 'DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND)' : 'ai_circuit_open_until'}
             WHERE business_id=?`,
            openCircuit
              ? [prevFails, classified.message.slice(0, 300), classified.permanent ? 1 : 0, cfg.circuitCooldownSeconds, businessId]
              : [prevFails, classified.message.slice(0, 300), classified.permanent ? 1 : 0, businessId],
          ).catch(() => {})
        }
      }
      throw Object.assign(fail(classified.httpStatus, classified.message), classified)
    }
  }
  throw Object.assign(fail(lastClassified?.httpStatus || 503, lastClassified?.message || 'Gemini unavailable.'), lastClassified || {})
}

export async function refreshModelAvailability(businessId) {
  const cfg = readAiConfig()
  requireThat(cfg.configured, 400, 'Set GEMINI_API_KEY in backend/.env first.')
  const client = getAiClient(cfg)
  try {
    const pager = await client.models.list({ config: { pageSize: 50 } })
    const available = []
    for await (const m of pager) {
      if ((m.supportedActions || []).includes('generateContent')) {
        const shortName = String(m.name || '').replace(/^models\//, '')
        if (!/image|nano-banana/i.test(shortName)) {
          available.push({
            id: shortName,
            displayName: m.displayName || shortName,
            inputTokenLimit: m.inputTokenLimit || null,
            outputTokenLimit: m.outputTokenLimit || null,
          })
        }
      }
    }
    await query(
      'UPDATE business_settings SET ai_available_models=?,ai_last_verified_at=UTC_TIMESTAMP() WHERE business_id=?',
      [JSON.stringify(available), businessId],
    )
    return available
  } catch (err) {
    const classified = classifyAiError(err)
    await query('UPDATE business_settings SET ai_last_error=? WHERE business_id=?', [
      classified.message.slice(0, 300),
      businessId,
    ]).catch(() => {})
    throw Object.assign(fail(classified.httpStatus, classified.message), classified)
  }
}

export async function testAiConnection(businessId) {
  const cfg = readAiConfig()
  if (!cfg.configured) {
    return {
      ok: false,
      error: 'GEMINI_API_KEY is not set in backend/.env.',
      settings: await getAiSettingsView(businessId),
    }
  }
  try {
    const available = await refreshModelAvailability(businessId).catch(() => null)
    const res = await callGeminiWithGuards({
      businessId,
      operation: 'connection_test',
      contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
      config: { temperature: 0, maxOutputTokens: 16 },
      ignoreCircuit: true,
    })
    await query(
      "UPDATE business_settings SET ai_needs_attention=0,ai_consecutive_failures=0,ai_circuit_open_until=NULL,ai_last_verified_at=UTC_TIMESTAMP(),ai_last_error='' WHERE business_id=?",
      [businessId],
    )
    return {
      ok: true,
      modelUsed: res.model,
      availableCount: Array.isArray(available) ? available.length : null,
      settings: await getAiSettingsView(businessId),
    }
  } catch (err) {
    const classified = classifyAiError(err)
    return {
      ok: false,
      httpStatus: classified.httpStatus,
      code: classified.code,
      error: classified.message,
      settings: await getAiSettingsView(businessId),
    }
  }
}

export async function getAiSettingsView(businessId) {
  const cfg = readAiConfig()
  const row = await one('SELECT * FROM business_settings WHERE business_id=?', [businessId])
  const stats = await one(
    `SELECT
      SUM(CASE WHEN processing_source='AI' AND created_at>=UTC_DATE() THEN 1 ELSE 0 END) requests_today,
      SUM(CASE WHEN processing_source='AI' AND status='Success' THEN 1 ELSE 0 END) successful_requests,
      SUM(CASE WHEN processing_source='AI' AND status='Failed' THEN 1 ELSE 0 END) failed_requests,
      SUM(CASE WHEN processing_source='AI' AND status='RateLimited' THEN 1 ELSE 0 END) rate_limit_errors,
      COALESCE(SUM(input_tokens),0) input_tokens,
      COALESCE(SUM(output_tokens),0) output_tokens,
      COALESCE(SUM(cached_tokens),0) cached_tokens,
      SUM(CASE WHEN status='Avoided' THEN 1 ELSE 0 END) deterministic_operations
     FROM ai_requests WHERE business_id=?`,
    [businessId],
  )
  const pendingJobs = await one(
    "SELECT COUNT(*) cnt FROM ai_jobs WHERE business_id=? AND status IN ('Queued','Processing','Retry scheduled')",
    [businessId],
  )
  let availableModels = []
  try {
    availableModels = row?.ai_available_models
      ? typeof row.ai_available_models === 'string'
        ? JSON.parse(row.ai_available_models)
        : row.ai_available_models
      : []
  } catch {
    availableModels = []
  }
  const activeModel = normalizeModelId(env.GEMINI_MODEL || row?.ai_primary_model || DEFAULT_PRIMARY_MODEL)
  const modelKnownAvailable =
    availableModels.length > 0 ? availableModels.some((m) => m.id === activeModel) : null
  const circuitOpen = Boolean(
    row?.ai_circuit_open_until &&
      Date.parse(String(row.ai_circuit_open_until).replace(' ', 'T') + 'Z') > Date.now(),
  )
  const connectionStatus = !cfg.configured
    ? 'Disconnected'
    : row?.ai_needs_attention
      ? 'Configuration attention required'
      : circuitOpen
        ? 'Temporarily paused (circuit breaker)'
        : row?.ai_last_success_at || row?.ai_last_verified_at
          ? 'Connected'
          : 'Configured (not verified yet)'

  return {
    provider: cfg.provider === 'gemini' ? 'Google Gemini' : cfg.provider,
    configured: cfg.configured,
    activeModel,
    rawModelSetting: env.GEMINI_MODEL || row?.ai_primary_model || DEFAULT_PRIMARY_MODEL,
    fallbackModel: cfg.fallbackModel || row?.ai_fallback_model || DEFAULT_FALLBACK_MODEL,
    modelFormatValid: validateModelFormat(activeModel),
    modelKnownAvailable,
    availableModels: availableModels.slice(0, 20),
    connectionStatus,
    needsAttention: Boolean(row?.ai_needs_attention),
    circuitOpenUntil: circuitOpen ? row.ai_circuit_open_until : null,
    consecutiveFailures: Number(row?.ai_consecutive_failures || 0),
    lastVerifiedAt: row?.ai_last_verified_at || null,
    lastSuccessAt: row?.ai_last_success_at || null,
    lastError: row?.ai_last_error || '',
    requestsToday: Number(stats?.requests_today || 0),
    successfulRequests: Number(stats?.successful_requests || 0),
    failedRequests: Number(stats?.failed_requests || 0),
    rateLimitErrors: Number(stats?.rate_limit_errors || 0),
    inputTokens: Number(stats?.input_tokens || 0),
    outputTokens: Number(stats?.output_tokens || 0),
    cachedTokens: Number(stats?.cached_tokens || 0),
    deterministicOperations: Number(stats?.deterministic_operations || 0),
    pendingJobs: Number(pendingJobs?.cnt || 0),
  }
}

export function buildCacheKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export async function getCachedAiResult(businessId, cacheKey) {
  const row = await one(
    'SELECT response_json FROM ai_cache WHERE business_id=? AND cache_key=? AND expires_at>UTC_TIMESTAMP() LIMIT 1',
    [businessId, cacheKey],
  )
  if (!row) return null
  try {
    return typeof row.response_json === 'string' ? JSON.parse(row.response_json) : row.response_json
  } catch {
    return null
  }
}

export async function setCachedAiResult(businessId, invoiceId, emailId, cacheKey, model, promptVersion, data) {
  await query(
    `INSERT INTO ai_cache(business_id,invoice_id,email_id,cache_key,model,prompt_version,response_json,expires_at)
     VALUES(?,?,?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 6 HOUR))
     ON DUPLICATE KEY UPDATE response_json=VALUES(response_json),model=VALUES(model),expires_at=VALUES(expires_at)`,
    [businessId, invoiceId, emailId || null, cacheKey, String(model || '').slice(0, 80), promptVersion, JSON.stringify(data)],
  ).catch(() => {})
}
