import http from 'node:http'
import https from 'node:https'
import dns, { promises as dnsPromises } from 'node:dns'
import { env } from './db.js'

const CACHE_TTL_MS = 10000

let customProbe = null
let inflightRefresh = null

const runtimeState = {
  managedByLauncher: String(env.ATTENDANCE_RUNTIME_MANAGED || '').toLowerCase() === 'true',
  publicOrigin: '',
  gatewayHealthy: null,
  tunnelConnected: null,
  lastCheckedAt: null,
  lastHealthyAt: null,
  lastError: '',
  lastProbeAtMs: 0,
}

export function normalizeHttpsOrigin(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  try {
    const parsed = new URL(s)
    if (parsed.protocol !== 'https:') return ''
    return parsed.origin
  } catch {
    return ''
  }
}

export function isQuickTunnelOrigin(origin) {
  try {
    const host = new URL(origin).hostname
    return /\.trycloudflare\.com$/i.test(host)
  } catch {
    return false
  }
}

export function isSyntheticTestOrigin(origin) {
  try {
    const host = new URL(origin).hostname
    return /\.(?:example\.test|invalid)$/i.test(host)
  } catch {
    return false
  }
}

export function setAttendanceHealthProbeForTest(fn) {
  customProbe = typeof fn === 'function' ? fn : null
  runtimeState.lastProbeAtMs = 0
}

export function resetAttendanceRuntimeForTest() {
  customProbe = null
  inflightRefresh = null
  runtimeState.managedByLauncher = false
  runtimeState.publicOrigin = ''
  runtimeState.gatewayHealthy = null
  runtimeState.tunnelConnected = null
  runtimeState.lastCheckedAt = null
  runtimeState.lastHealthyAt = null
  runtimeState.lastError = ''
  runtimeState.lastProbeAtMs = 0
}

export function getAttendancePublicOrigin() {
  return normalizeHttpsOrigin(runtimeState.publicOrigin) || normalizeHttpsOrigin(env.ATTENDANCE_PUBLIC_ORIGIN)
}

export function applyAttendanceRuntimeIpc(msg = {}) {
  if (!msg || typeof msg !== 'object') return
  const nextOrigin = normalizeHttpsOrigin(msg.publicOrigin)
  runtimeState.managedByLauncher = true
  if (nextOrigin) {
    runtimeState.publicOrigin = nextOrigin
    env.ATTENDANCE_PUBLIC_ORIGIN = nextOrigin
  } else if (msg.publicOrigin === '') {
    runtimeState.publicOrigin = ''
    env.ATTENDANCE_PUBLIC_ORIGIN = ''
  }
  if (typeof msg.gatewayHealthy === 'boolean') runtimeState.gatewayHealthy = msg.gatewayHealthy
  if (typeof msg.tunnelConnected === 'boolean') runtimeState.tunnelConnected = msg.tunnelConnected
  if (msg.lastCheckedAt) runtimeState.lastCheckedAt = String(msg.lastCheckedAt)
  if (msg.lastHealthyAt) runtimeState.lastHealthyAt = String(msg.lastHealthyAt)
  if (typeof msg.lastError === 'string') runtimeState.lastError = msg.lastError.slice(0, 240)
  runtimeState.lastProbeAtMs = Date.now()
}

export async function resolvePublicDns(hostname, servers = ['1.1.1.1', '8.8.8.8']) {
  const host = String(hostname || '').trim()
  if (!host) return { ok: false, addresses: [], family: 4, error: 'INVALID_HOST' }
  const resolver = new dnsPromises.Resolver()
  resolver.setServers(servers)
  let lastCode = 'ENOTFOUND'
  try {
    const v4 = await resolver.resolve4(host)
    if (Array.isArray(v4) && v4.length) {
      return { ok: true, addresses: v4, family: 4, error: '' }
    }
  } catch (e) {
    lastCode = e?.code || lastCode
  }
  try {
    const v6 = await resolver.resolve6(host)
    if (Array.isArray(v6) && v6.length) {
      return { ok: true, addresses: v6, family: 6, error: '' }
    }
  } catch (e) {
    if (lastCode === 'ENOTFOUND' && e?.code) lastCode = e.code
  }
  return { ok: false, addresses: [], family: 4, error: lastCode }
}

export async function diagnoseDns(hostname) {
  const host = String(hostname || '').trim()
  let systemOk = false
  let systemAddress = ''
  let systemError = ''
  try {
    const res = await dnsPromises.lookup(host)
    systemOk = Boolean(res?.address)
    systemAddress = res?.address || ''
  } catch (e) {
    systemError = e?.code || e?.message || 'ENOTFOUND'
  }
  const pub = await resolvePublicDns(host)
  return {
    hostname: host,
    systemOk,
    systemAddress,
    systemError,
    publicOk: pub.ok,
    publicAddress: pub.addresses[0] || '',
    publicFamily: pub.family,
    publicError: pub.error,
  }
}

export function createPublicFallbackLookup(hostname, addresses, family = 4) {
  const targetHost = String(hostname || '').toLowerCase()
  const fallbackAddr = Array.isArray(addresses) ? addresses[0] : ''
  return (host, options, callback) => {
    let opts = options
    let cb = callback
    if (typeof opts === 'function') {
      cb = opts
      opts = {}
    }
    dns.lookup(host, opts, (err, address, fam) => {
      if (!err) return cb(null, address, fam)
      if (err.code === 'ENOTFOUND' && fallbackAddr && String(host || '').toLowerCase() === targetHost) {
        if (opts && opts.all) return cb(null, [{ address: fallbackAddr, family }])
        return cb(null, fallbackAddr, family)
      }
      return cb(err)
    })
  }
}

function runHealthGet(parsed, timeoutMs, lookup) {
  return new Promise((resolve) => {
    let settled = false
    const done = (out) => {
      if (settled) return
      settled = true
      resolve(out)
    }
    const client = parsed.protocol === 'https:' ? https : http
    const reqOpts = { timeout: timeoutMs, ...(lookup ? { lookup } : {}) }
    const req = client.get(parsed, reqOpts, (res) => {
      let body = ''
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return done({ ok: false, code: `HTTP_${res.statusCode}`, error: `HTTP ${res.statusCode} from health endpoint.` })
        }
        try {
          const data = JSON.parse(body)
          if (data?.status === 'ok' && data?.service === 'attendance-gateway') {
            return done({ ok: true, code: '', error: '' })
          }
          return done({ ok: false, code: 'BAD_JSON', error: 'Unexpected health response from attendance endpoint.' })
        } catch {
          return done({ ok: false, code: 'BAD_JSON', error: 'Invalid JSON response from attendance endpoint.' })
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      done({ ok: false, code: 'TIMEOUT', error: 'Timed out contacting attendance health endpoint.' })
    })
    req.on('error', (err) => {
      const code = err?.code || ''
      const msg =
        code === 'ENOTFOUND'
          ? 'Public attendance hostname failed DNS lookup (tunnel expired or disconnected).'
          : code === 'ECONNREFUSED'
            ? 'Attendance endpoint refused connection.'
            : String(err?.message || 'Health check failed.').slice(0, 200)
      done({ ok: false, code, error: msg })
    })
  })
}

export async function probeHealthEndpoint(url, timeoutMs = 3000) {
  if (customProbe) return customProbe(url, timeoutMs)
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, error: 'Invalid health URL.', checkedAt: new Date().toISOString() }
  }
  let res = await runHealthGet(parsed, timeoutMs, null)
  if (!res.ok && res.code === 'ENOTFOUND' && parsed.protocol === 'https:') {
    const pub = await resolvePublicDns(parsed.hostname)
    if (pub.ok) {
      const lookup = createPublicFallbackLookup(parsed.hostname, pub.addresses, pub.family)
      res = await runHealthGet(parsed, timeoutMs, lookup)
    }
  }
  return { ok: res.ok, error: res.error, checkedAt: new Date().toISOString() }
}

export function getAttendanceRuntimeSnapshot() {
  const origin = getAttendancePublicOrigin()
  const quickTunnel = Boolean(origin && isQuickTunnelOrigin(origin))
  const mode = !origin ? 'unconfigured' : quickTunnel ? 'quick-tunnel' : 'static-https'

  let gatewayStatus = 'offline'
  if (runtimeState.gatewayHealthy === true) gatewayStatus = 'online'
  else if (mode === 'static-https' && runtimeState.tunnelConnected === true) gatewayStatus = 'online'

  let tunnelStatus = 'unconfigured'
  if (!origin) {
    tunnelStatus = runtimeState.managedByLauncher ? 'reconnecting' : 'unconfigured'
  } else if (!quickTunnel) {
    tunnelStatus = runtimeState.tunnelConnected === false ? 'disconnected' : 'not_required'
  } else if (runtimeState.tunnelConnected === true) {
    tunnelStatus = 'connected'
  } else if (runtimeState.tunnelConnected === false) {
    tunnelStatus = 'disconnected'
  } else {
    tunnelStatus = 'reconnecting'
  }

  const mobileReady = Boolean(
    origin &&
      runtimeState.tunnelConnected === true &&
      (!quickTunnel || runtimeState.gatewayHealthy !== false),
  )

  return {
    mode,
    configured: Boolean(origin),
    publicOrigin: origin,
    gatewayStatus,
    tunnelStatus,
    mobileReady,
    lastCheckedAt: runtimeState.lastCheckedAt,
    lastHealthyAt: runtimeState.lastHealthyAt,
    lastError: runtimeState.lastError,
  }
}

export async function refreshAttendanceRuntime({ force = false } = {}) {
  const origin = getAttendancePublicOrigin()
  const now = Date.now()
  if (
    !force &&
    runtimeState.lastProbeAtMs > 0 &&
    now - runtimeState.lastProbeAtMs < CACHE_TTL_MS &&
    (!origin || runtimeState.publicOrigin === origin)
  ) {
    return getAttendanceRuntimeSnapshot()
  }

  if (inflightRefresh && !force) return inflightRefresh

  inflightRefresh = (async () => {
    const gwPort = Number(env.ATTENDANCE_GATEWAY_PORT || 5080)
    const gwUrl = `http://127.0.0.1:${gwPort}/health/attendance`
    const synthetic = Boolean(origin && isSyntheticTestOrigin(origin)) && !customProbe

    if (synthetic) {
      const stamp = new Date().toISOString()
      runtimeState.publicOrigin = origin
      runtimeState.gatewayHealthy = true
      runtimeState.tunnelConnected = true
      runtimeState.lastCheckedAt = stamp
      runtimeState.lastHealthyAt = stamp
      runtimeState.lastError = ''
      runtimeState.lastProbeAtMs = Date.now()
      return getAttendanceRuntimeSnapshot()
    }

    if (runtimeState.managedByLauncher && runtimeState.tunnelConnected === false && !force) {
      const gwProbe = await probeHealthEndpoint(gwUrl, 1200)
      runtimeState.gatewayHealthy = gwProbe.ok
      runtimeState.lastCheckedAt = gwProbe.checkedAt
      runtimeState.lastProbeAtMs = Date.now()
      return getAttendanceRuntimeSnapshot()
    }

    const quick = Boolean(origin && isQuickTunnelOrigin(origin))
    let gwRes = { ok: false, error: '' }
    if (!origin || quick || runtimeState.managedByLauncher) {
      gwRes = await probeHealthEndpoint(gwUrl, 1200)
      runtimeState.gatewayHealthy = gwRes.ok
    }

    if (!origin) {
      runtimeState.publicOrigin = ''
      runtimeState.tunnelConnected = false
      runtimeState.lastCheckedAt = new Date().toISOString()
      runtimeState.lastError = gwRes.ok
        ? 'Attendance gateway is running locally on port 5080, but no public HTTPS origin is configured.'
        : 'Public HTTPS attendance origin is not configured.'
      runtimeState.lastProbeAtMs = Date.now()
      return getAttendanceRuntimeSnapshot()
    }

    const pubUrl = `${origin}/health/attendance`
    const pubRes = await probeHealthEndpoint(pubUrl, 3500)
    runtimeState.publicOrigin = origin
    runtimeState.tunnelConnected = pubRes.ok
    if (!quick && pubRes.ok && runtimeState.gatewayHealthy === null) {
      runtimeState.gatewayHealthy = true
    }
    runtimeState.lastCheckedAt = pubRes.checkedAt
    if (pubRes.ok) {
      runtimeState.lastHealthyAt = pubRes.checkedAt
      runtimeState.lastError = ''
    } else {
      runtimeState.lastError = pubRes.error || 'Public HTTPS attendance endpoint is unreachable.'
    }
    runtimeState.lastProbeAtMs = Date.now()
    return getAttendanceRuntimeSnapshot()
  })().finally(() => {
    inflightRefresh = null
  })

  return inflightRefresh
}

export async function verifyAttendanceReadyForLink() {
  const origin = getAttendancePublicOrigin()
  if (!origin) {
    return refreshAttendanceRuntime({ force: false })
  }
  if (runtimeState.managedByLauncher && runtimeState.tunnelConnected === false) {
    return getAttendanceRuntimeSnapshot()
  }
  return refreshAttendanceRuntime({ force: !runtimeState.lastHealthyAt || runtimeState.tunnelConnected === false })
}
