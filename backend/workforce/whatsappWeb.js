import { existsSync } from 'node:fs'
import { rm, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import pkg from 'whatsapp-web.js'
import QRCode from 'qrcode'
import { env, query, one, requireThat } from '../db.js'

const { Client, LocalAuth, MessageMedia } = pkg
const require = createRequire(import.meta.url)

const SESSION_ROOT = path.resolve(process.cwd(), '.local', 'whatsapp-sessions')
const sessions = new Map()
const incomingHandlers = new Set()
const ackHandlers = new Set()
let customClientFactory = null

export function registerIncomingMessageHandler(fn) {
  if (typeof fn === 'function') incomingHandlers.add(fn)
  return () => incomingHandlers.delete(fn)
}

export function registerAckHandler(fn) {
  if (typeof fn === 'function') ackHandlers.add(fn)
  return () => ackHandlers.delete(fn)
}

export function setWhatsAppWebFactory(fn) {
  customClientFactory = fn || null
}

export function isSessionReady(businessId) {
  const entry = sessions.get(Number(businessId))
  return Boolean(entry && entry.status === 'connected' && entry.client)
}

export function resolveChromeExecutable() {
  const candidates = [
    env.WA_CHROME_PATH,
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean)
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  try {
    const pw = require('@playwright/test')
    const exe = pw?.chromium?.executablePath?.()
    if (exe && existsSync(exe)) return exe
  } catch {}
  return undefined
}

function getOrCreateEntry(businessId) {
  const id = Number(businessId)
  let entry = sessions.get(id)
  if (!entry) {
    entry = {
      businessId: id,
      status: 'disconnected',
      sessionState: 'Disconnected',
      qrDataUrl: '',
      qrExpiresAt: null,
      accountName: '',
      phoneNumber: '',
      lastError: '',
      updatedAt: null,
      client: null,
      initPromise: null,
      destroying: false,
      lastIncomingAt: null,
      lastIncomingKind: '',
      lastProcessedAt: null,
      lastProcessedModule: '',
      incomingFailures: 0,
      lastIncomingError: '',
    }
    sessions.set(id, entry)
  }
  return entry
}

async function persistSessionDb(businessId, patch) {
  const fields = []
  const vals = []
  for (const [k, v] of Object.entries(patch)) {
    fields.push(`${k}=?`)
    vals.push(v)
  }
  fields.push('wa_web_updated_at=UTC_TIMESTAMP()')
  vals.push(businessId)
  await query(`UPDATE workforce_settings SET ${fields.join(',')} WHERE business_id=?`, vals).catch(() => {})
}

function sanitizeWaError(err) {
  const raw = String(err?.message || err || 'WhatsApp Web session error').trim()
  return raw.slice(0, 280)
}

async function applyMessageAck(businessId, messageId, ack) {
  if (!messageId) return
  let nextState = null
  let extra = ''
  if (ack === 1) nextState = 'Sent'
  else if (ack === 2) {
    nextState = 'Delivered'
    extra = ', r.delivered_at=COALESCE(r.delivered_at,UTC_TIMESTAMP())'
  } else if (ack >= 3) {
    nextState = 'Read'
    extra =
      ', r.delivered_at=COALESCE(r.delivered_at,UTC_TIMESTAMP()), r.read_at=COALESCE(r.read_at,UTC_TIMESTAMP())'
  } else if (ack < 0) {
    nextState = 'Failed'
    extra = ", r.detail=IF(r.detail='', 'WhatsApp delivery rejected.', r.detail)"
  }
  if (!nextState) return
  const allowedPrev =
    nextState === 'Sent'
      ? "'Submitted'"
      : nextState === 'Delivered'
        ? "'Submitted','Sent'"
        : nextState === 'Read'
          ? "'Submitted','Sent','Delivered'"
          : "'Submitted','Sent','Delivered'"
  await query(
    `UPDATE workforce_notification_recipients r
     JOIN workforce_notifications n ON n.id=r.notification_id
     SET r.state=?${extra}
     WHERE n.channel='whatsapp_web' AND r.business_id=? AND r.provider_id=? AND r.state IN (${allowedPrev})`,
    [nextState, businessId, String(messageId)],
  ).catch(() => {})
}

function buildStatusView(entry, dbRow = null) {
  let status = entry.status
  if (status === 'qr_ready' && entry.qrExpiresAt && Date.now() > entry.qrExpiresAt) {
    entry.qrDataUrl = ''
    entry.qrExpiresAt = null
    status = 'initializing'
    entry.status = 'initializing'
    entry.sessionState = 'Waiting for fresh QR code'
  }
  const connected = status === 'connected'
  const dbEnabled = Boolean(dbRow?.wa_web_enabled)
  return {
    connected,
    ready: connected,
    status,
    sessionState: entry.sessionState || (dbEnabled && status === 'disconnected' ? 'Reconnecting' : 'Disconnected'),
    qrDataUrl: status === 'qr_ready' ? entry.qrDataUrl : '',
    qrExpiresInSeconds:
      status === 'qr_ready' && entry.qrExpiresAt
        ? Math.max(0, Math.ceil((entry.qrExpiresAt - Date.now()) / 1000))
        : 0,
    accountName: entry.accountName || (connected ? dbRow?.wa_web_name || '' : ''),
    phoneNumber: entry.phoneNumber || (connected ? dbRow?.wa_web_number || '' : ''),
    lastError: entry.lastError || (!connected && dbRow?.wa_web_error ? dbRow.wa_web_error : ''),
    updatedAt: entry.updatedAt || dbRow?.wa_web_updated_at || null,
    diagnostics: {
      listenerAttached: Boolean(entry.client && entry.client._dpListenersAttached),
      listenerActive: Boolean(entry.client && connected && incomingHandlers.size > 0),
      handlerCount: incomingHandlers.size,
      lastIncomingAt: entry.lastIncomingAt,
      lastIncomingKind: entry.lastIncomingKind,
      lastProcessedAt: entry.lastProcessedAt,
      lastProcessedModule: entry.lastProcessedModule,
      incomingFailures: entry.incomingFailures || 0,
      lastIncomingError: entry.lastIncomingError || '',
    },
    unofficialNotice:
      'Uses WhatsApp Web linked-device automation (whatsapp-web.js). This is not an official Meta API and may require re-linking if WhatsApp logs out the device.',
  }
}

export async function getSessionStatus(businessId, dbRow = null) {
  const row =
    dbRow ||
    (await one(
      'SELECT wa_web_enabled,wa_web_status,wa_web_name,wa_web_number,wa_web_error,wa_web_updated_at FROM workforce_settings WHERE business_id=?',
      [businessId],
    ))
  const entry = getOrCreateEntry(businessId)
  return buildStatusView(entry, row)
}

export async function getSessionQr(businessId) {
  const st = await getSessionStatus(businessId)
  return {
    status: st.status,
    sessionState: st.sessionState,
    connected: st.connected,
    qrDataUrl: st.qrDataUrl,
    qrExpiresInSeconds: st.qrExpiresInSeconds,
    lastError: st.lastError,
  }
}

export async function resolveIncomingSenderPhone(client, msg) {
  const from = String(msg?.from || '').trim()
  if (!from) return { senderPhone: '', method: 'missing_from' }
  if (from.endsWith('@c.us')) {
    const digits = from.slice(0, -5).replace(/\D/g, '')
    if (digits.length >= 8 && digits.length <= 15) {
      return { senderPhone: `+${digits}`, method: 'c.us' }
    }
    return { senderPhone: '', method: 'invalid_cus' }
  }
  if (from.endsWith('@lid')) {
    const lidUser = from.slice(0, -4).replace(/\D/g, '')
    if (typeof client?.getContactLidAndPhone === 'function') {
      const mappings = await client.getContactLidAndPhone([from]).catch(() => null)
      const hit = Array.isArray(mappings)
        ? mappings.find((m) => String(m?.pn || '').endsWith('@c.us'))
        : null
      if (hit?.pn) {
        const digits = String(hit.pn).slice(0, -5).replace(/\D/g, '')
        if (digits.length >= 8 && digits.length <= 15) {
          return { senderPhone: `+${digits}`, method: 'lid_pn_lookup' }
        }
      }
    }
    if (typeof msg?.getContact === 'function') {
      const contact = await msg.getContact().catch(() => null)
      const server = String(contact?.id?.server || '')
      if (server === 'c.us') {
        const digits = String(contact?.number || contact?.id?.user || '').replace(/\D/g, '')
        if (digits.length >= 8 && digits.length <= 15 && digits !== lidUser) {
          return { senderPhone: `+${digits}`, method: 'contact_cus' }
        }
      }
    }
    return { senderPhone: '', method: 'lid_unresolved' }
  }
  if (typeof msg?.getContact === 'function') {
    const contact = await msg.getContact().catch(() => null)
    if (contact?.id?.server === 'c.us') {
      const digits = String(contact?.number || contact?.id?.user || '').replace(/\D/g, '')
      if (digits.length >= 8 && digits.length <= 15) {
        return { senderPhone: `+${digits}`, method: 'contact_cus' }
      }
    }
  }
  return { senderPhone: '', method: 'unsupported_jid' }
}

async function clearLocalAuthDir(businessId) {
  const dir = path.join(SESSION_ROOT, `session-ws-${Number(businessId)}`)
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

export async function initSession(businessId) {
  const b = Number(businessId)
  const entry = getOrCreateEntry(b)
  if (entry.status === 'connected' && entry.client) {
    return getSessionStatus(b)
  }
  if (entry.initPromise) {
    return entry.initPromise
  }

  entry.destroying = false
  entry.status = 'initializing'
  entry.sessionState = 'Starting WhatsApp Web session...'
  entry.lastError = ''
  entry.qrDataUrl = ''
  entry.qrExpiresAt = null
  entry.updatedAt = new Date().toISOString()

  entry.initPromise = (async () => {
    try {
      await persistSessionDb(b, { wa_web_status: 'initializing', wa_web_error: '' })
      let client
      if (customClientFactory) {
        client = customClientFactory(b, { SESSION_ROOT })
      } else {
        await mkdir(SESSION_ROOT, { recursive: true })
        const executablePath = resolveChromeExecutable()
        client = new Client({
          authStrategy: new LocalAuth({
            clientId: `ws-${b}`,
            dataPath: SESSION_ROOT,
          }),
          puppeteer: {
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
          },
        })
      }
      entry.client = client

      client.on('qr', async (qr) => {
        if (entry.destroying || entry.client !== client) return
        if (['authenticating', 'connected'].includes(entry.status)) return
        try {
          const dataUrl = await QRCode.toDataURL(qr, { width: 280, margin: 2 })
          if (
            entry.destroying ||
            entry.client !== client ||
            ['authenticating', 'connected'].includes(entry.status)
          ) {
            return
          }
          entry.qrDataUrl = dataUrl
          entry.qrExpiresAt = Date.now() + 55000
          entry.status = 'qr_ready'
          entry.sessionState = 'Scan QR code with WhatsApp Linked Devices'
          entry.lastError = ''
          entry.updatedAt = new Date().toISOString()
          await persistSessionDb(b, { wa_web_status: 'qr_ready', wa_web_error: '' })
        } catch (err) {
          entry.lastError = sanitizeWaError(err)
        }
      })

      client.on('authenticated', async () => {
        if (entry.destroying || entry.client !== client) return
        entry.qrDataUrl = ''
        entry.qrExpiresAt = null
        entry.status = 'authenticating'
        entry.sessionState = 'Authenticated, loading WhatsApp chats...'
        entry.lastError = ''
        entry.updatedAt = new Date().toISOString()
        await persistSessionDb(b, { wa_web_enabled: 1, wa_web_status: 'authenticating', wa_web_error: '' })
      })

      client.on('ready', async () => {
        if (entry.destroying || entry.client !== client) return
        const info = client.info || {}
        const userDigits = String(info.wid?.user || '').replace(/\D/g, '')
        entry.qrDataUrl = ''
        entry.qrExpiresAt = null
        entry.status = 'connected'
        entry.sessionState = 'Connected & Ready'
        entry.accountName = String(info.pushname || info.me?.pushname || 'WhatsApp Business User').slice(0, 120)
        entry.phoneNumber = userDigits ? `+${userDigits}` : ''
        entry.lastError = ''
        entry.updatedAt = new Date().toISOString()
        await persistSessionDb(b, {
          wa_web_enabled: 1,
          wa_web_status: 'connected',
          wa_web_name: entry.accountName || null,
          wa_web_number: entry.phoneNumber || null,
          wa_web_error: '',
        })
      })

      client.on('auth_failure', async (msg) => {
        if (entry.client !== client) return
        const reason = sanitizeWaError(msg || 'WhatsApp authentication failed.')
        entry.qrDataUrl = ''
        entry.qrExpiresAt = null
        entry.status = 'auth_failure'
        entry.sessionState = 'Authentication failed'
        entry.lastError = reason
        entry.accountName = ''
        entry.phoneNumber = ''
        entry.updatedAt = new Date().toISOString()
        await persistSessionDb(b, {
          wa_web_enabled: 0,
          wa_web_status: 'auth_failure',
          wa_web_name: null,
          wa_web_number: null,
          wa_web_error: reason,
        })
        await clearLocalAuthDir(b)
        entry.client = null
      })

      client.on('disconnected', async (reason) => {
        if (entry.client !== client) return
        const desc = String(reason || 'Disconnected')
        const loggedOut = /LOGOUT|UNPAIRED/i.test(desc)
        entry.qrDataUrl = ''
        entry.qrExpiresAt = null
        entry.status = 'disconnected'
        entry.sessionState = loggedOut ? 'Logged out from phone' : 'Disconnected'
        entry.accountName = ''
        entry.phoneNumber = ''
        entry.lastError = loggedOut ? 'WhatsApp linked device was logged out. Connect again to scan a new QR.' : desc.slice(0, 280)
        entry.updatedAt = new Date().toISOString()
        entry.client = null
        await client.destroy().catch(() => {})
        if (loggedOut) await clearLocalAuthDir(b)
        await persistSessionDb(b, {
          wa_web_enabled: loggedOut ? 0 : 1,
          wa_web_status: 'disconnected',
          wa_web_name: null,
          wa_web_number: null,
          wa_web_error: entry.lastError,
        })
      })

      client.on('message_ack', async (msg, ack) => {
        const msgId = msg?.id?._serialized || msg?.id?.id
        await applyMessageAck(b, msgId, ack)
        for (const fn of ackHandlers) {
          try {
            await fn({ businessId: b, messageId: msgId, ack })
          } catch {}
        }
      })

      if (!client._dpListenersAttached) {
        client._dpListenersAttached = true
        client.on('message', async (msg) => {
          if (entry.destroying || entry.client !== client) return
          try {
            if (!msg || msg.fromMe || msg.isStatus || msg.broadcast) return
            const from = String(msg.from || '')
            if (
              !from ||
              from === 'status@broadcast' ||
              from.endsWith('@g.us') ||
              from.endsWith('@newsletter')
            ) {
              return
            }
            const ignoredTypes = new Set([
              'e2e_notification',
              'notification_template',
              'call_log',
              'gp2',
              'protocol',
              'revoked',
            ])
            if (msg.type && ignoredTypes.has(String(msg.type).toLowerCase())) return

            entry.lastIncomingAt = new Date().toISOString()
            entry.lastIncomingKind = from.endsWith('@lid') ? 'lid' : from.endsWith('@c.us') ? 'c.us' : 'other'

            const { senderPhone, method } = await resolveIncomingSenderPhone(client, msg)
            if (!senderPhone) {
              if (method === 'lid_unresolved') {
                entry.lastIncomingError =
                  'Incoming @lid contact could not be resolved to a verified phone number.'
                console.warn(
                  'Incoming WhatsApp @lid sender unresolved safely for workspace',
                  b,
                )
              }
              return
            }
            for (const fn of incomingHandlers) {
              try {
                const res = await fn({ businessId: b, msg, senderPhone, resolutionMethod: method })
                if (res && res.handled) {
                  entry.lastProcessedAt = new Date().toISOString()
                  entry.lastProcessedModule = res.module || 'Incoming handler'
                }
              } catch (err) {
                if (err?.status === 409) continue
                const safeErr = sanitizeWaError(err)
                entry.incomingFailures = (entry.incomingFailures || 0) + 1
                entry.lastIncomingError = safeErr
                console.error('Incoming WhatsApp handler error:', safeErr)
              }
            }
          } catch (err) {
            const safeErr = sanitizeWaError(err)
            entry.incomingFailures = (entry.incomingFailures || 0) + 1
            entry.lastIncomingError = safeErr
            console.error('Incoming WhatsApp message dispatch failed:', safeErr)
          }
        })
      }

      await client.initialize()
      return getSessionStatus(b)
    } catch (err) {
      const msg = sanitizeWaError(err)
      entry.status = 'error'
      entry.sessionState = 'Initialization failed'
      entry.lastError = msg
      entry.qrDataUrl = ''
      entry.qrExpiresAt = null
      entry.client = null
      entry.updatedAt = new Date().toISOString()
      await persistSessionDb(b, { wa_web_status: 'error', wa_web_error: msg })
      return getSessionStatus(b)
    } finally {
      entry.initPromise = null
    }
  })()

  return entry.initPromise
}

export async function disconnectSession(businessId) {
  const b = Number(businessId)
  const entry = getOrCreateEntry(b)
  entry.destroying = true
  const activeClient = entry.client
  entry.client = null
  entry.qrDataUrl = ''
  entry.qrExpiresAt = null
  entry.status = 'disconnected'
  entry.sessionState = 'Disconnected'
  entry.accountName = ''
  entry.phoneNumber = ''
  entry.lastError = ''
  entry.updatedAt = new Date().toISOString()
  if (activeClient) {
    try {
      await activeClient.logout().catch(() => {})
    } finally {
      await activeClient.destroy().catch(() => {})
    }
  }
  await clearLocalAuthDir(b)
  await persistSessionDb(b, {
    wa_web_enabled: 0,
    wa_web_status: 'disconnected',
    wa_web_name: null,
    wa_web_number: null,
    wa_web_error: '',
  })
  entry.destroying = false
  return getSessionStatus(b)
}

export async function sendWhatsAppWebMessage(businessId, { toMobile, text, attachment = null }) {
  const b = Number(businessId)
  const entry = getOrCreateEntry(b)
  requireThat(
    entry.status === 'connected' && entry.client,
    409,
    'WhatsApp is not connected. Open Workforce → Notifications and scan the QR code first.',
  )
  const digits = String(toMobile || '').replace(/\D/g, '')
  requireThat(digits.length >= 8 && digits.length <= 15, 422, 'Worker does not have a valid phone number.')

  let chatId = `${digits}@c.us`
  if (typeof entry.client.getNumberId === 'function') {
    const numberId = await entry.client.getNumberId(digits).catch((err) => {
      const msg = sanitizeWaError(err)
      throw Object.assign(new Error(msg), { responseCode: 502, providerDetail: msg })
    })
    if (!numberId?._serialized) {
      throw Object.assign(new Error('Recipient phone number is not registered on WhatsApp.'), {
        responseCode: 404,
        providerDetail: 'Recipient mobile number is not registered on WhatsApp.',
      })
    }
    chatId = numberId._serialized
  }

  let sentMsg
  if (attachment) {
    const rawData = attachment.data || attachment.bytes
    const media = new MessageMedia(
      attachment.mime,
      Buffer.from(rawData).toString('base64'),
      attachment.name,
    )
    const isVisual = attachment.mime.startsWith('image/') || attachment.mime === 'video/mp4'
    sentMsg = await entry.client.sendMessage(chatId, media, {
      caption: text || '',
      ...(isVisual ? {} : { sendMediaAsDocument: true }),
    })
  } else {
    sentMsg = await entry.client.sendMessage(chatId, text)
  }
  const messageId = String(sentMsg?.id?._serialized || sentMsg?.id?.id || '')
  requireThat(messageId, 502, 'WhatsApp Web did not return a message identifier.')
  return messageId
}

export function restoreWorkforceWhatsAppSessions() {
  setImmediate(async () => {
    try {
      const rows = await query(
        'SELECT business_id FROM workforce_settings WHERE wa_web_enabled=1',
      )
      for (const { business_id: b } of rows) {
        const dir = path.join(SESSION_ROOT, `session-ws-${Number(b)}`)
        if (existsSync(dir) || customClientFactory) {
          await initSession(b).catch((err) =>
            console.error('Workforce WhatsApp restore error for workspace', b, sanitizeWaError(err)),
          )
        } else {
          await persistSessionDb(b, {
            wa_web_status: 'disconnected',
            wa_web_error: 'Saved WhatsApp Web session folder not found; scan QR to connect.',
          })
        }
      }
    } catch (err) {
      console.error('Workforce WhatsApp restore skipped:', sanitizeWaError(err))
    }
  })
}

export async function shutdownWhatsAppSessions() {
  for (const entry of sessions.values()) {
    entry.destroying = true
    if (entry.client) {
      await entry.client.destroy().catch(() => {})
      entry.client = null
    }
  }
}
