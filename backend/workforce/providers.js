import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { env, query, one, requireThat } from '../db.js'
import { mode, checkLive } from '../transport.js'
import { gmailTransport } from '../mail.js'
import { templates } from './domain.js'
import { isSessionReady, sendWhatsAppWebMessage } from './whatsappWeb.js'

const GRAPH_VERSION_RE = /^v\d+\.\d+$/
const PHONE_ID_RE = /^\d{5,32}$/

function secretKey() {
  return createHash('sha256')
    .update(String(env.SESSION_SECRET || 'duespilot-workforce-local-key'))
    .digest()
}

export function sealSecret(plain) {
  const text = String(plain || '').trim()
  if (!text) return null
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secretKey(), iv)
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, enc]).toString('base64')
}

export function openSecret(sealed) {
  const raw = String(sealed || '').trim()
  if (!raw) return ''
  try {
    const buf = Buffer.from(raw, 'base64')
    if (buf.length <= 28) return ''
    const iv = buf.subarray(0, 12)
    const tag = buf.subarray(12, 28)
    const enc = buf.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', secretKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

export function maskSecret(secret) {
  const s = String(secret || '').trim()
  if (!s) return ''
  return s.length <= 6 ? '••••' : '••••' + s.slice(-4)
}

export function scrubMetaError(rawText, token = '') {
  let msg = String(rawText || 'WhatsApp Cloud API request failed').trim()
  if (token && token.length >= 6) msg = msg.split(token).join('[redacted]')
  if (env.WORKFORCE_WA_TOKEN && env.WORKFORCE_WA_TOKEN.length >= 6) {
    msg = msg.split(env.WORKFORCE_WA_TOKEN).join('[redacted]')
  }
  return msg.slice(0, 450)
}

function parseMetaErrorBody(status, bodyText, token = '') {
  try {
    const parsed = JSON.parse(bodyText)
    const e = parsed?.error || parsed
    const code = e?.code ? `Meta #${e.code}` : `HTTP ${status}`
    const sub = e?.error_subcode ? `/${e.error_subcode}` : ''
    const detail = e?.error_data?.details ? ` — ${e.error_data.details}` : ''
    const msg = e?.message || bodyText
    return scrubMetaError(`[${code}${sub}] ${msg}${detail}`, token)
  } catch {
    return scrubMetaError(`WhatsApp API returned HTTP ${status}: ${bodyText || 'Unknown error'}`, token)
  }
}

function envCloudMatches(businessId) {
  return (
    String(businessId) === String(env.WORKFORCE_WA_BUSINESS_ID || '') &&
    Boolean(env.WORKFORCE_WA_TOKEN) &&
    /^\d+$/.test(env.WORKFORCE_WA_PHONE_ID || '') &&
    GRAPH_VERSION_RE.test(env.WORKFORCE_WA_VERSION || '')
  )
}

export function resolveCloudConfig(s) {
  if (!s || s.wa_disconnected) return null
  if (
    s.wa_connected &&
    PHONE_ID_RE.test(String(s.wa_phone_id || '')) &&
    GRAPH_VERSION_RE.test(String(s.wa_version || 'v21.0'))
  ) {
    const token = openSecret(s.wa_token_enc)
    if (token) {
      return {
        source: 'workspace',
        businessId: s.business_id,
        businessAccountId: s.wa_business_account_id || '',
        phoneId: s.wa_phone_id,
        token,
        version: s.wa_version || 'v21.0',
        prefix: s.wa_template_prefix || 'duespilot_',
        verifyToken: s.wa_verify_token || env.WORKFORCE_WA_VERIFY_TOKEN || '',
        appSecret: openSecret(s.wa_app_secret_enc) || env.WORKFORCE_WA_APP_SECRET || '',
      }
    }
  }
  if (envCloudMatches(s.business_id)) {
    return {
      source: 'environment',
      businessId: s.business_id,
      businessAccountId: '',
      phoneId: env.WORKFORCE_WA_PHONE_ID,
      token: env.WORKFORCE_WA_TOKEN,
      version: env.WORKFORCE_WA_VERSION,
      prefix: env.WORKFORCE_WA_TEMPLATE_PREFIX || 'duespilot_',
      verifyToken: env.WORKFORCE_WA_VERIFY_TOKEN || '',
      appSecret: env.WORKFORCE_WA_APP_SECRET || '',
    }
  }
  return null
}

export function hasSavedCloudConfig(s) {
  if (!s) return false
  const hasDb = Boolean(s.wa_phone_id && s.wa_token_enc)
  const hasEnv = envCloudMatches(s.business_id)
  return hasDb || hasEnv
}

export function cloud(b, s = null) {
  if (s) return Boolean(resolveCloudConfig(s))
  return envCloudMatches(b)
}

export function capabilities(s) {
  const cfg = resolveCloudConfig(s)
  const configured = hasSavedCloudConfig(s)
  const activeSource = cfg?.source || (configured ? 'saved' : 'none')
  return {
    email: mode(s) === 'Gmail',
    manual: true,
    cloud: Boolean(cfg),
    whatsapp_web: isSessionReady(s.business_id),
    mailbox: mode(s) === 'Gmail' ? s.mailbox : null,
    whatsapp: {
      cloudConnected: Boolean(cfg),
      cloudConfigured: configured,
      disconnected: Boolean(s?.wa_disconnected),
      source: activeSource,
      providerType: cfg
        ? 'WhatsApp Business Platform (Official Meta Cloud API)'
        : 'WhatsApp Click-to-Chat (Manual Linked Device)',
      phoneId: cfg?.phoneId || s?.wa_phone_id || (envCloudMatches(s?.business_id) ? env.WORKFORCE_WA_PHONE_ID : ''),
      businessAccountId: cfg?.businessAccountId || s?.wa_business_account_id || '',
      displayNumber: s?.wa_display_number || '',
      verifiedName: s?.wa_verified_name || '',
      apiVersion: cfg?.version || s?.wa_version || env.WORKFORCE_WA_VERSION || 'v21.0',
      templatePrefix: cfg?.prefix || s?.wa_template_prefix || env.WORKFORCE_WA_TEMPLATE_PREFIX || 'duespilot_',
      tokenHint: cfg ? maskSecret(cfg.token) : s?.wa_token_enc ? maskSecret(openSecret(s.wa_token_enc)) : '',
      hasVerifyToken: Boolean(cfg?.verifyToken || s?.wa_verify_token || env.WORKFORCE_WA_VERIFY_TOKEN),
      hasAppSecret: Boolean(cfg?.appSecret || s?.wa_app_secret_enc || env.WORKFORCE_WA_APP_SECRET),
      automaticAvailable: Boolean(cfg),
      manualAvailable: true,
      lastCheckedAt: s?.wa_last_checked_at || null,
      lastError: s?.wa_last_error || '',
      webhookPath: '/api/webhooks/workforce-whatsapp',
    },
  }
}

export async function verifyCloudConnection({ phoneId, token, version = 'v21.0' }) {
  requireThat(PHONE_ID_RE.test(String(phoneId || '')), 422, 'Enter a valid numeric Meta Phone Number ID.')
  requireThat(GRAPH_VERSION_RE.test(String(version || '')), 422, 'Enter an API version such as v21.0.')
  requireThat(String(token || '').trim().length >= 10, 422, 'Enter a valid Meta Cloud API access token.')
  let r
  try {
    r = await fetch(
      `https://graph.facebook.com/${version}/${phoneId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token.trim()}` },
        signal: AbortSignal.timeout(12000),
      },
    )
  } catch (e) {
    throw Object.assign(new Error(scrubMetaError(`Unable to reach graph.facebook.com: ${e.message}`, token)), {
      status: 502,
    })
  }
  const bodyText = await r.text().catch(() => '')
  if (!r.ok) {
    throw Object.assign(new Error(parseMetaErrorBody(r.status, bodyText, token)), {
      status: r.status === 401 || r.status === 403 ? 401 : r.status >= 500 ? 502 : 422,
    })
  }
  let data = {}
  try {
    data = JSON.parse(bodyText)
  } catch {
    throw Object.assign(new Error('Invalid JSON response from Meta Graph API.'), { status: 502 })
  }
  return {
    ok: true,
    phoneId,
    version,
    displayNumber: String(data.display_phone_number || ''),
    verifiedName: String(data.verified_name || ''),
    qualityRating: String(data.quality_rating || ''),
    codeVerificationStatus: String(data.code_verification_status || ''),
  }
}

export async function sendCloudTemplateMessage(cfg, { toMobile, templateName, languageCode = 'en', parameters = [] }) {
  requireThat(cfg?.token && cfg?.phoneId, 409, 'WhatsApp Business Platform is not connected for this workspace.')
  const components = parameters.length ? [{ type: 'body', parameters }] : []
  const r = await fetch(
    `https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: String(toMobile || '').replace(/^\+/, ''),
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          ...(components.length ? { components } : {}),
        },
      }),
      signal: AbortSignal.timeout(15000),
    },
  )
  const rawText = await r.text().catch(() => '')
  if (!r.ok) {
    const detail = parseMetaErrorBody(r.status, rawText, cfg.token)
    const responseCode = r.status === 429 || r.status >= 500 ? 450 : 550
    throw Object.assign(new Error(detail), {
      responseCode,
      providerDetail: detail,
      httpStatus: r.status,
    })
  }
  let data = {}
  try {
    data = JSON.parse(rawText)
  } catch {
    throw Object.assign(new Error('Invalid JSON response from WhatsApp Cloud API.'), {
      providerDetail: 'Provider returned malformed JSON response after POST.',
    })
  }
  requireThat(data.messages?.[0]?.id, 502, 'No provider message ID returned by WhatsApp API.')
  return data.messages[0].id
}

export async function submit(s, j) {
  requireThat(!s.demo, 403, 'External worker notifications are disabled in Demo Mode.')
  if (j.channel === 'email') {
    checkLive(s)
    const sent = await gmailTransport().sendMail({
      from: env.EMAIL_USER,
      to: j.destination,
      subject: j.title,
      text: j.body,
      messageId: '<workforce-' + j.business_id + '-' + j.id + '@duespilot.local>',
      ...(j.attachment
        ? {
            attachments: [
              {
                filename: j.attachment.name,
                content: Buffer.from(j.attachment.data),
                contentType: j.attachment.mime,
              },
            ],
          }
        : {}),
    })
    requireThat(
      sent.accepted?.some((a) => String(a).toLowerCase() === j.destination.toLowerCase()),
      502,
      'Recipient rejected.',
    )
    return sent.messageId
  }
  if (j.channel === 'whatsapp_web') {
    return sendWhatsAppWebMessage(s.business_id, {
      toMobile: j.destination,
      text: j.body,
      attachment: j.attachment || null,
    })
  }
  const cfg = resolveCloudConfig(s)
  requireThat(
    cfg,
    409,
    'WhatsApp Business API is disconnected or not configured for this workspace.',
  )
  const source = templates[j.template]?.[j.language === 'Hindi' ? 1 : 0]
  requireThat(
    source && !j.custom_body,
    422,
    'WhatsApp Business requires an approved standard template.',
  )
  const name = (cfg.prefix || 'duespilot_') + j.template
  const params = [...source.matchAll(/\{(name|department|company)\}/g)].map(([, k]) => ({
    type: 'text',
    text: k === 'company' ? s.company : j[k] || '—',
  }))
  return sendCloudTemplateMessage(cfg, {
    toMobile: j.destination,
    templateName: name,
    languageCode: j.language === 'Hindi' ? 'hi' : 'en',
    parameters: params,
  })
}

async function resolveWebhookTarget(phoneNumberId) {
  if (phoneNumberId) {
    const row = await one(
      'SELECT business_id,wa_phone_id,wa_verify_token,wa_app_secret_enc FROM workforce_settings WHERE wa_phone_id=? AND wa_connected=1 AND wa_disconnected=0 LIMIT 1',
      [String(phoneNumberId)],
    )
    if (row) {
      return {
        businessId: row.business_id,
        phoneId: row.wa_phone_id,
        verifyToken: row.wa_verify_token || env.WORKFORCE_WA_VERIFY_TOKEN || '',
        appSecret: openSecret(row.wa_app_secret_enc) || env.WORKFORCE_WA_APP_SECRET || '',
      }
    }
  }
  if (env.WORKFORCE_WA_BUSINESS_ID && env.WORKFORCE_WA_PHONE_ID) {
    return {
      businessId: Number(env.WORKFORCE_WA_BUSINESS_ID),
      phoneId: env.WORKFORCE_WA_PHONE_ID,
      verifyToken: env.WORKFORCE_WA_VERIFY_TOKEN || '',
      appSecret: env.WORKFORCE_WA_APP_SECRET || '',
    }
  }
  return null
}

function validMetaSignature(raw, sigHeader, secret) {
  if (!Buffer.isBuffer(raw) || !secret || !sigHeader) return false
  const expected = Buffer.from(
    'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
  )
  const sig = Buffer.from(String(sigHeader))
  return expected.length === sig.length && timingSafeEqual(expected, sig)
}

export function callbacks(app) {
  const path = '/api/webhooks/workforce-whatsapp'
  app.get(path, async (req, res) => {
    const token = String(req.query['hub.verify_token'] || '')
    let matched = Boolean(env.WORKFORCE_WA_VERIFY_TOKEN && token === env.WORKFORCE_WA_VERIFY_TOKEN)
    if (!matched && token) {
      const row = await one(
        'SELECT business_id FROM workforce_settings WHERE wa_verify_token=? LIMIT 1',
        [token],
      )
      matched = Boolean(row)
    }
    if (!matched || req.query['hub.mode'] !== 'subscribe') return res.sendStatus(403)
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''))
  })

  app.post(path, async (req, res) => {
    const raw = req.body
    if (!Buffer.isBuffer(raw)) return res.sendStatus(403)
    let payload
    try {
      payload = JSON.parse(raw.toString('utf8'))
    } catch {
      return res.sendStatus(400)
    }
    const sigHeader = req.get('X-Hub-Signature-256') || ''
    const firstPhoneId = payload?.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id
    const initialTarget = await resolveWebhookTarget(firstPhoneId)
    if (!initialTarget?.appSecret || !validMetaSignature(raw, sigHeader, initialTarget.appSecret)) {
      return res.sendStatus(403)
    }

    const allowedPrev = {
      Sent: ['Submitted'],
      Delivered: ['Submitted', 'Sent'],
      Read: ['Submitted', 'Sent', 'Delivered'],
      Failed: ['Submitted', 'Sent', 'Delivered'],
    }

    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {}
        const target =
          v.metadata?.phone_number_id === initialTarget.phoneId
            ? initialTarget
            : await resolveWebhookTarget(v.metadata?.phone_number_id)
        if (!target || String(v.metadata?.phone_number_id || '') !== String(target.phoneId || '')) {
          continue
        }
        if (!validMetaSignature(raw, sigHeader, target.appSecret)) {
          return res.sendStatus(403)
        }
        for (const x of v.statuses || []) {
          const state = {
            sent: 'Sent',
            delivered: 'Delivered',
            read: 'Read',
            failed: 'Failed',
          }[x.status]
          if (!state || !x.id) continue
          const prevList = allowedPrev[state]
          const placeholders = prevList.map(() => '?').join(',')
          const errInfo =
            state === 'Failed' && x.errors?.[0]
              ? scrubMetaError(
                  `[Meta #${x.errors[0].code || 'ERR'}] ${x.errors[0].title || x.errors[0].message || 'Delivery failed'}${x.errors[0].error_data?.details ? ' — ' + x.errors[0].error_data.details : ''}`,
                )
              : null
          const extraSet =
            state === 'Delivered'
              ? ', r.delivered_at=COALESCE(r.delivered_at,UTC_TIMESTAMP())'
              : state === 'Read'
                ? ', r.delivered_at=COALESCE(r.delivered_at,UTC_TIMESTAMP()), r.read_at=COALESCE(r.read_at,UTC_TIMESTAMP())'
                : state === 'Failed' && errInfo
                  ? ', r.detail=?'
                  : ''
          const params = [state]
          if (state === 'Failed' && errInfo) params.push(errInfo)
          params.push(target.businessId, x.id, ...prevList)

          const result = await query(
            `UPDATE workforce_notification_recipients r
             JOIN workforce_notifications n ON n.id=r.notification_id
             SET r.state=?${extraSet}
             WHERE n.channel='cloud' AND r.business_id=? AND r.provider_id=? AND r.state IN (${placeholders})`,
            params,
          )
          if (!result.affectedRows) {
            const existing = await one(
              "SELECT r.id FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id WHERE r.business_id=? AND n.channel='cloud' AND r.provider_id=? LIMIT 1",
              [target.businessId, x.id],
            )
            if (
              !existing &&
              (await one(
                "SELECT r.id FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id WHERE r.business_id=? AND n.channel='cloud' AND r.state='Processing' LIMIT 1",
                [target.businessId],
              ))
            ) {
              return res.sendStatus(503)
            }
          }
        }
      }
    }
    res.sendStatus(200)
  })
}
