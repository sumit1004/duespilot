import { existsSync } from 'node:fs'
import { rm, mkdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { createRequire } from 'node:module'
import pkg from 'whatsapp-web.js'
import QRCode from 'qrcode'
import { env, query, one, requireThat } from '../db.js'
import { installFramenavigatedGuard, isRecoverableFrameError } from './whatsappCompat.js'

const { Client, LocalAuth, MessageMedia } = pkg
const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)

const SESSION_ROOT = path.resolve(
  process.cwd(), '.local',
  env.NODE_ENV === 'test' ? 'qa-whatsapp-sessions' : 'whatsapp-sessions',
)
const sessions = new Map()
const incomingHandlers = new Set()
const ackHandlers = new Set()
let customClientFactory = null

installFramenavigatedGuard(Client)

function maxConcurrentSessions() {
  const fallback = env.NODE_ENV === 'test' ? 32 : 8
  return Math.max(1, Number(env.WA_MAX_CONCURRENT_SESSIONS || fallback))
}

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

export function getAuthTimeoutMs() {
  const raw = Number(env.WA_AUTH_TIMEOUT_MS || 120000)
  return Number.isFinite(raw) && raw >= 15000 ? raw : 120000
}

export function isAutoRestoreEnabled() {
  return String(env.WA_AUTO_RESTORE ?? 'true').trim().toLowerCase() !== 'false'
}

const MAX_RECONNECT_ATTEMPTS = 3
let retryDelaysMs = [2000, 5000, 10000]
export function setRetryDelaysForTest(delays) {
  retryDelaysMs = Array.isArray(delays) && delays.length ? delays : [2000, 5000, 10000]
}

const STATUS_LABELS = {
  disconnected: 'Disconnected',
  initializing: 'Starting browser',
  loading: 'Loading WhatsApp Web',
  restoring: 'Restoring session',
  waiting_qr: 'Waiting for QR',
  qr_ready: 'Scan QR',
  authenticating: 'Authenticating',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  auth_failure: 'Connection failed',
  error: 'Connection failed',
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
      failurePromise: null,
      destroying: false,
      retryAttempt: 0,
      retryTimer: null,
      nextRetryAt: null,
      sessionNeedsReset: false,
      loadingPercent: null,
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

async function recoverFromAsyncClientFailure(entry, client, b, error) {
  if (entry.client !== client || entry.destroying || entry.failurePromise) return
  entry.failurePromise = (async () => {
    const reason = sanitizeWaError(error)
    console.error(
      `WhatsApp Web asynchronous ${isRecoverableFrameError(error) ? 'frame' : 'provider'} failure for workspace`,
      b,
      reason,
    )
    entry.destroying = true
    entry.client = null
    entry.qrDataUrl = ''
    entry.qrExpiresAt = null
    entry.status = 'reconnecting'
    entry.sessionState = 'Recovering WhatsApp Web browser session...'
    entry.lastError = reason
    entry.updatedAt = new Date().toISOString()
    client._dpDuesPilotActive = false
    await persistSessionDb(b, { wa_web_status: 'reconnecting', wa_web_error: reason })
    await client.destroy().catch(() => {})
    if (!customClientFactory) await cleanupOrphanedSessionBrowser(b, { onlyDeadParents: true }).catch(() => {})
    entry.destroying = false
    if (scheduleReconnectRetry(b, entry, 'reconnect', reason)) {
      await persistSessionDb(b, { wa_web_status: 'reconnecting', wa_web_error: reason })
    } else {
      entry.status = 'error'
      entry.sessionState = 'Connection failed'
      entry.lastError = reason
      await persistSessionDb(b, { wa_web_status: 'error', wa_web_error: reason })
    }
  })().finally(() => {
    entry.failurePromise = null
  })
  await entry.failurePromise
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
    status = 'waiting_qr'
    entry.status = 'waiting_qr'
    entry.sessionState = 'Waiting for fresh QR code'
  }
  const connected = status === 'connected'
  const dbEnabled = Boolean(dbRow?.wa_web_enabled)
  const effectiveStatus =
    status === 'disconnected' && entry.retryTimer
      ? 'reconnecting'
      : status
  return {
    connected,
    ready: connected,
    status: effectiveStatus,
    statusLabel: STATUS_LABELS[effectiveStatus] || 'Disconnected',
    sessionState: entry.sessionState || (dbEnabled && effectiveStatus === 'disconnected' ? 'Reconnecting' : 'Disconnected'),
    qrDataUrl: effectiveStatus === 'qr_ready' ? entry.qrDataUrl : '',
    qrExpiresInSeconds:
      effectiveStatus === 'qr_ready' && entry.qrExpiresAt
        ? Math.max(0, Math.ceil((entry.qrExpiresAt - Date.now()) / 1000))
        : 0,
    accountName: entry.accountName || (connected ? dbRow?.wa_web_name || '' : ''),
    phoneNumber: entry.phoneNumber || (connected ? dbRow?.wa_web_number || '' : ''),
    lastError: entry.lastError || (!connected && dbRow?.wa_web_error ? dbRow.wa_web_error : ''),
    sessionNeedsReset: Boolean(entry.sessionNeedsReset),
    retryAttempt: entry.retryAttempt || 0,
    nextRetryAt: entry.nextRetryAt || null,
    loadingPercent: entry.loadingPercent,
    authTimeoutMs: getAuthTimeoutMs(),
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
  // A simulated logout must never touch a real Chromium profile with the same workspace ID.
  if (customClientFactory) return
  const dir = path.join(SESSION_ROOT, `session-ws-${Number(businessId)}`)
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

async function clearStaleBrowserLocks(sessionDir) {
  for (const name of ['lockfile', 'DevToolsActivePort', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    await rm(path.join(sessionDir, name), { force: true }).catch(() => {})
  }
}

export async function cleanupOrphanedSessionBrowser(businessId, { onlyDeadParents = true } = {}) {
  const sessionDir = path.join(SESSION_ROOT, `session-ws-${Number(businessId)}`)
  if (!existsSync(sessionDir)) return { terminated: 0 }
  let terminated = 0
  let remaining = 0
  if (process.platform === 'win32') {
    const escapedDir = sessionDir.replace(/'/g, "''")
    const psScript = [
      `$target = '${escapedDir}';`,
      `$deadOnly = ${onlyDeadParents ? '$true' : '$false'};`,
      `$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe' OR Name = 'msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($target) -and ($_.CommandLine -notlike '*--type=*') });`,
      `$killed = 0; $alive = 0;`,
      `foreach ($p in $procs) {`,
      `  if ($p.ParentProcessId -eq ${process.pid}) { $alive++; continue }`,
      `  $parentAlive = $false;`,
      `  if ($deadOnly -and $p.ParentProcessId) { $parentAlive = [bool](Get-Process -Id $p.ParentProcessId -ErrorAction SilentlyContinue) }`,
      `  if (-not $deadOnly -or -not $parentAlive) {`,
      `    & taskkill /PID $p.ProcessId /T /F | Out-Null;`,
      `    $killed++`,
      `  } else { $alive++ }`,
      `}`,
      `Write-Output "$killed,$alive"`,
    ].join(' ')
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], {
      windowsHide: true,
      timeout: 8000,
    }).catch(() => ({ stdout: '0,0' }))
    const [k = '0', a = '0'] = String(stdout || '').trim().split(',')
    terminated = Number(k) || 0
    remaining = Number(a) || 0
    if (remaining === 0) {
      await clearStaleBrowserLocks(sessionDir)
    }
  } else {
    const { stdout } = await execFileAsync('pgrep', ['-f', sessionDir], { timeout: 4000 }).catch(() => ({
      stdout: '',
    }))
    const pids = String(stdout || '')
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM')
        terminated++
      } catch {
        remaining++
      }
    }
    if (remaining === 0) {
      await clearStaleBrowserLocks(sessionDir)
    }
  }
  return { terminated, remaining }
}

function attachClientListeners(entry, client, b) {
  if (client._dpListenersAttached) return
  client._dpListenersAttached = true
  client._dpDuesPilotActive = true

  client.on('dp_frame_error', (error) => {
    void recoverFromAsyncClientFailure(entry, client, b, error).catch((failure) =>
      console.error('WhatsApp Web recovery failed for workspace', b, sanitizeWaError(failure)),
    )
  })
  client.on('dp_provider_error', (error) => {
    void recoverFromAsyncClientFailure(entry, client, b, error).catch((failure) =>
      console.error('WhatsApp Web provider recovery failed for workspace', b, sanitizeWaError(failure)),
    )
  })

  client.on('loading_screen', (percent, message) => {
    if (entry.destroying || entry.client !== client) return
    const pct = Number.isFinite(Number(percent)) ? Math.round(Number(percent)) : null
    entry.loadingPercent = pct
    if (!['qr_ready', 'authenticating', 'connected'].includes(entry.status)) {
      entry.status = pct !== null && pct >= 99 ? 'waiting_qr' : 'loading'
    }
    entry.sessionState =
      pct !== null && pct >= 99
        ? 'Waiting for QR or session handshake...'
        : pct !== null
          ? `Loading WhatsApp Web (${pct}%)...`
          : String(message || 'Loading WhatsApp Web...')
    entry.updatedAt = new Date().toISOString()
  })

  client.on('change_state', (state) => {
    if (entry.destroying || entry.client !== client) return
    const upper = String(state || '').toUpperCase()
    if (upper === 'UNPAIRED' || upper === 'UNPAIRED_IDLE') {
      if (!['qr_ready', 'authenticating', 'connected'].includes(entry.status)) {
        entry.status = 'waiting_qr'
        entry.sessionState = 'Waiting for QR code...'
        entry.updatedAt = new Date().toISOString()
      }
    } else if (upper === 'OPENING' || upper === 'PAIRING') {
      if (!['connected', 'qr_ready'].includes(entry.status)) {
        entry.sessionState = `WhatsApp state: ${upper}`
        entry.updatedAt = new Date().toISOString()
      }
    }
  })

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
      entry.qrExpiresAt = Date.now() + 65000
      entry.status = 'qr_ready'
      entry.sessionNeedsReset = false
      entry.retryAttempt = 0
      entry.loadingPercent = null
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
    entry.sessionNeedsReset = false
    entry.retryAttempt = 0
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
    entry.sessionNeedsReset = false
    entry.retryAttempt = 0
    entry.nextRetryAt = null
    entry.loadingPercent = null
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
    client._dpDuesPilotActive = false
    const reason = sanitizeWaError(msg || 'WhatsApp authentication failed.')
    entry.qrDataUrl = ''
    entry.qrExpiresAt = null
    entry.status = 'auth_failure'
    entry.sessionState = 'Authentication failed'
    entry.lastError = reason
    entry.sessionNeedsReset = true
    entry.retryAttempt = 0
    entry.loadingPercent = null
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
    entry.client = null
  })

  client.on('disconnected', async (reason) => {
    if (entry.client !== client) return
    client._dpDuesPilotActive = false
    const desc = String(reason || 'Disconnected')
    const loggedOut = /LOGOUT|UNPAIRED/i.test(desc)
    entry.qrDataUrl = ''
    entry.qrExpiresAt = null
    entry.status = 'disconnected'
    entry.sessionState = loggedOut ? 'Logged out from phone' : 'Disconnected'
    entry.accountName = ''
    entry.phoneNumber = ''
    entry.lastError = loggedOut
      ? 'WhatsApp linked device was logged out. Connect again to scan a new QR.'
      : desc.slice(0, 280)
    entry.updatedAt = new Date().toISOString()
    entry.client = null
    await client.destroy().catch(() => {})
    // A provider logout is surfaced for explicit owner recovery. Do not delete
    // LocalAuth files here; only an explicit Reset/Disconnect action may clear
    // the saved session, and the compatibility adapter must not make that
    // destructive decision from an asynchronous navigation callback.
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
            console.warn('Incoming WhatsApp @lid sender unresolved safely for workspace', b)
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

async function inspectFailedWhatsAppPage(client) {
  const page = client?.pupPage
  if (!page || (typeof page.isClosed === 'function' && page.isClosed())) return null
  return Promise.race([
    page.evaluate(async () => {
      const txt = (document.body?.innerText || '').replace(/\s+/g, ' ')
      const hasQrScreen = Boolean(
        document.querySelector('canvas[aria-label*="Scan"], div[data-ref]') ||
          /Scan to log in|Link with phone number/i.test(txt),
      )
      let wawcUserCount = null
      try {
        wawcUserCount = await new Promise((resolve) => {
          const req = indexedDB.open('wawc')
          req.onerror = () => resolve(null)
          req.onsuccess = () => {
            const db = req.result
            if (!db.objectStoreNames.contains('user')) {
              db.close()
              return resolve(null)
            }
            const cReq = db.transaction('user', 'readonly').objectStore('user').count()
            cReq.onsuccess = () => {
              db.close()
              resolve(cReq.result)
            }
            cReq.onerror = () => {
              db.close()
              resolve(null)
            }
          }
        })
      } catch {}
      let sockState = null
      try {
        sockState = window.require?.('WAWebSocketModel')?.Socket?.state || null
      } catch {}
      return {
        url: location.href,
        debugVersion: window.Debug?.VERSION || null,
        sockState,
        hasQrScreen,
        wawcUserCount,
      }
    }),
    new Promise((res) => setTimeout(() => res(null), 2000)),
  ]).catch(() => null)
}

function clearRetryTimer(entry) {
  if (entry.retryTimer) {
    clearTimeout(entry.retryTimer)
    entry.retryTimer = null
  }
  entry.nextRetryAt = null
}

function scheduleReconnectRetry(b, entry, mode, reason) {
  clearRetryTimer(entry)
  if (entry.retryAttempt >= MAX_RECONNECT_ATTEMPTS) return false
  const delayMs = retryDelaysMs[Math.min(entry.retryAttempt, retryDelaysMs.length - 1)]
  entry.retryAttempt += 1
  entry.status = 'reconnecting'
  entry.nextRetryAt = new Date(Date.now() + delayMs).toISOString()
  entry.sessionState = `Reconnecting in ${Math.max(1, Math.round(delayMs / 1000))}s (attempt ${entry.retryAttempt}/${MAX_RECONNECT_ATTEMPTS})...`
  entry.lastError = reason
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = null
    entry.nextRetryAt = null
    if (!entry.destroying) {
      initSession(b, { mode: mode === 'restore' ? 'restore' : 'reconnect', keepRetryCount: true }).catch(
        () => {},
      )
    }
  }, delayMs)
  if (typeof entry.retryTimer.unref === 'function') entry.retryTimer.unref()
  return true
}

async function createWhatsAppClient(b) {
  if (customClientFactory) {
    return customClientFactory(b, { SESSION_ROOT })
  }
  await mkdir(SESSION_ROOT, { recursive: true })
  const executablePath = resolveChromeExecutable()
  return new Client({
    authTimeoutMs: getAuthTimeoutMs(),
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

export async function initSession(businessId, { mode = 'connect', keepRetryCount = false } = {}) {
  const b = Number(businessId)
  requireThat(Number.isInteger(b) && b > 0, 400, 'Invalid workspace for WhatsApp Web session.')
  const entry = getOrCreateEntry(b)
  if (entry.status === 'connected' && entry.client) {
    return getSessionStatus(b)
  }
  if (entry.initPromise) {
    return entry.initPromise
  }
  const activeSessions = [...sessions.values()].filter((candidate) =>
    candidate.businessId !== b && (candidate.client || candidate.initPromise),
  ).length
  requireThat(
    activeSessions < maxConcurrentSessions(),
    429,
    'The WhatsApp browser session limit is reached. Disconnect an unused workspace session and retry.',
  )

  clearRetryTimer(entry)
  if (!keepRetryCount) entry.retryAttempt = 0
  entry.destroying = false
  const initialStatus = mode === 'restore' ? 'restoring' : mode === 'reconnect' ? 'reconnecting' : 'initializing'
  entry.status = initialStatus
  entry.sessionState =
    mode === 'restore'
      ? 'Restoring saved WhatsApp Web session...'
      : mode === 'reconnect'
        ? `Reconnecting WhatsApp Web (attempt ${entry.retryAttempt}/${MAX_RECONNECT_ATTEMPTS})...`
        : 'Starting browser...'
  if (!keepRetryCount) entry.lastError = ''
  entry.sessionNeedsReset = false
  entry.qrDataUrl = ''
  entry.qrExpiresAt = null
  entry.loadingPercent = null
  entry.updatedAt = new Date().toISOString()

  entry.initPromise = (async () => {
    let client = null
    let deadlockTimer = null
    let preCapturedDiag = null
    const stopWatchdog = () => {
      if (deadlockTimer) {
        clearInterval(deadlockTimer)
        deadlockTimer = null
      }
    }
    try {
      await persistSessionDb(b, {
        wa_web_status: initialStatus,
        ...(keepRetryCount ? {} : { wa_web_error: '' }),
      })
      if (entry.client) {
        const stale = entry.client
        entry.client = null
        stale._dpDuesPilotActive = false
        await stale.destroy().catch(() => {})
      }
      if (!customClientFactory) {
        await cleanupOrphanedSessionBrowser(b, { onlyDeadParents: true })
      }
      client = await createWhatsAppClient(b)
      entry.client = client
      attachClientListeners(entry, client, b)

      if (!customClientFactory) {
        const startedAt = Date.now()
        let deadlockedTicks = 0
        deadlockTimer = setInterval(async () => {
          if (entry.destroying || entry.client !== client || !client?.pupPage) return
          if (['qr_ready', 'authenticating', 'connected'].includes(entry.status)) return
          if (Date.now() - startedAt < 18000) return
          const d = await inspectFailedWhatsAppPage(client)
          if (entry.destroying || entry.client !== client) return
          if (d && d.hasQrScreen && !d.sockState && (d.wawcUserCount === 0 || d.wawcUserCount === null)) {
            deadlockedTicks += 1
            if (deadlockedTicks >= 3) {
              stopWatchdog()
              preCapturedDiag = d
              await client.destroy().catch(() => {})
            }
          } else {
            deadlockedTicks = 0
          }
        }, 3000)
      }

      try {
        await client.initialize()
      } catch (initErr) {
        if (
          !preCapturedDiag &&
          !entry.destroying &&
          !customClientFactory &&
          /browser is already running for/i.test(String(initErr?.message || ''))
        ) {
          client._dpDuesPilotActive = false
          await client.destroy().catch(() => {})
          await cleanupOrphanedSessionBrowser(b, { onlyDeadParents: false })
          client = await createWhatsAppClient(b)
          entry.client = client
          attachClientListeners(entry, client, b)
          await client.initialize()
        } else {
          throw initErr
        }
      } finally {
        stopWatchdog()
      }
      return getSessionStatus(b)
    } catch (err) {
      stopWatchdog()
      if (entry.destroying) {
        entry.client = null
        return getSessionStatus(b)
      }
      const diag = preCapturedDiag || (!customClientFactory ? await inspectFailedWhatsAppPage(client) : null)
      let msg = sanitizeWaError(err)
      let needsReset = false
      if (diag && diag.hasQrScreen && (!diag.sockState || diag.wawcUserCount === 0)) {
        needsReset = true
        msg =
          'Saved WhatsApp Web session is unpaired/logged out (0 stored user credentials) and its old browser profile blocked WAWebSocketModel injection. Click "Reset session & scan new QR" to start a fresh QR scan.'
      } else if (/Waiting failed|auth timeout/i.test(msg)) {
        msg = `WhatsApp Web timed out while initializing (${msg}).${diag?.url?.startsWith('chrome-error://') ? ' Network or DNS connection to web.whatsapp.com failed.' : ''}`
      }
      entry.destroying = true
      if (client) client._dpDuesPilotActive = false
      await client?.destroy().catch(() => {})
      if (!customClientFactory) {
        await cleanupOrphanedSessionBrowser(b, { onlyDeadParents: true }).catch(() => {})
      }
      entry.destroying = false
      entry.qrDataUrl = ''
      entry.qrExpiresAt = null
      entry.loadingPercent = null
      entry.client = null
      entry.sessionNeedsReset = needsReset
      entry.updatedAt = new Date().toISOString()

      const shouldRetry = !needsReset && !/not found|INVALID|chrome/i.test(msg)
      if (shouldRetry && scheduleReconnectRetry(b, entry, mode, msg)) {
        await persistSessionDb(b, { wa_web_status: 'reconnecting', wa_web_error: msg })
      } else {
        entry.status = 'error'
        entry.sessionState = needsReset ? 'Session unpaired / reset required' : 'Connection failed'
        entry.lastError = msg
        await persistSessionDb(b, { wa_web_status: 'error', wa_web_error: msg })
      }
      return getSessionStatus(b)
    } finally {
      stopWatchdog()
      entry.initPromise = null
    }
  })()

  return entry.initPromise
}

export async function resetSession(businessId) {
  const b = Number(businessId)
  const entry = getOrCreateEntry(b)
  clearRetryTimer(entry)
  entry.retryAttempt = 0
  entry.sessionNeedsReset = false
  entry.destroying = true
  const pendingInit = entry.initPromise
  const activeClient = entry.client
  entry.client = null
  if (activeClient) {
    activeClient._dpDuesPilotActive = false
    await activeClient.destroy().catch(() => {})
  }
  if (pendingInit) {
    await pendingInit.catch(() => {})
  }
  const lateClient = entry.client
  if (lateClient) {
    entry.client = null
    lateClient._dpDuesPilotActive = false
    await lateClient.destroy().catch(() => {})
  }
  if (!customClientFactory) {
    await cleanupOrphanedSessionBrowser(b, { onlyDeadParents: false }).catch(() => {})
    await clearLocalAuthDir(b)
  }
  entry.destroying = false
  return initSession(b, { mode: 'connect' })
}

export async function disconnectSession(businessId) {
  const b = Number(businessId)
  const entry = getOrCreateEntry(b)
  clearRetryTimer(entry)
  entry.retryAttempt = 0
  entry.sessionNeedsReset = false
  entry.destroying = true
  const pendingInit = entry.initPromise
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
    activeClient._dpDuesPilotActive = false
    try {
      await activeClient.logout().catch(() => {})
    } finally {
      await activeClient.destroy().catch(() => {})
    }
  }
  if (pendingInit) {
    await pendingInit.catch(() => {})
  }
  const lateClient = entry.client
  if (lateClient) {
    entry.client = null
    lateClient._dpDuesPilotActive = false
    await lateClient.destroy().catch(() => {})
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
      if (!isAutoRestoreEnabled()) {
        for (const { business_id: b } of rows) {
          const entry = getOrCreateEntry(b)
          entry.status = 'disconnected'
          entry.sessionState = 'Automatic restore disabled; connect manually.'
          entry.lastError = ''
          entry.updatedAt = new Date().toISOString()
        }
        return
      }
      for (const { business_id: b } of rows) {
        const dir = path.join(SESSION_ROOT, `session-ws-${Number(b)}`)
        if (existsSync(dir) || customClientFactory) {
          await initSession(b, { mode: 'restore' }).catch((err) =>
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
    clearRetryTimer(entry)
    entry.destroying = true
    const pendingInit = entry.initPromise
    if (entry.client) entry.client._dpDuesPilotActive = false
    if (entry.client) {
      await entry.client.destroy().catch(() => {})
      entry.client = null
    }
    if (pendingInit) await pendingInit.catch(() => {})
    const lateClient = entry.client
    if (lateClient) {
      entry.client = null
      lateClient._dpDuesPilotActive = false
      await lateClient.destroy().catch(() => {})
    }
  }
}
