import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import dotenv from 'dotenv'
import {
  resolvePublicDns,
  diagnoseDns,
  createPublicFallbackLookup,
  probeHealthEndpoint,
} from '../backend/attendanceRuntime.js'

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true })

export function parseCloudflaredUrl(text) {
  const matches = String(text || '').matchAll(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/gi)
  for (const m of matches) {
    const sub = m[1].toLowerCase()
    if (sub && sub !== 'api' && sub !== 'www') {
      return `https://${sub}.trycloudflare.com`
    }
  }
  return ''
}

export function assertSafeDevelopmentDatabase({
  dbName = process.env.DB_NAME || '',
  nodeEnv = process.env.NODE_ENV || 'development',
  allowIsolated = process.env.DUESPILOT_ALLOW_ISOLATED_DEV === 'true',
} = {}) {
  const database = String(dbName || '').trim()
  const isolated = /_(?:qa|test)$/i.test(database)
  if (isolated && nodeEnv !== 'test' && !allowIsolated) {
    throw new Error(
      `[Startup] Refusing normal development startup against isolated database '${database}'. ` +
        'Clear DB_NAME or set DUESPILOT_ALLOW_ISOLATED_DEV=true only for an intentional local inspection. ' +
        'Use the npm QA/test scripts for isolated verification.',
    )
  }
  return { database, isolated }
}

export function resolveCloudflaredCommand(customCmd = null) {
  const candidates = []
  if (customCmd) candidates.push(customCmd)
  if (process.env.CLOUDFLARED_PATH) candidates.push(process.env.CLOUDFLARED_PATH)
  candidates.push('cloudflared')

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || ''
    const userProfile = process.env.USERPROFILE || ''
    candidates.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    )
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'))
    }
    if (userProfile) {
      candidates.push(path.join(userProfile, 'scoop', 'shims', 'cloudflared.exe'))
    }
    try {
      const regPs =
        "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"
      const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', regPs], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
      })
      for (const dir of String(out.stdout || '').split(';')) {
        const clean = dir.trim()
        if (clean) candidates.push(path.join(clean, 'cloudflared.exe'))
      }
    } catch {}
  }

  const seen = new Set()
  for (const cmd of candidates) {
    if (!cmd || seen.has(cmd)) continue
    seen.add(cmd)
    if ((cmd.includes('\\') || cmd.includes('/')) && !existsSync(cmd)) continue
    const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    if (!res.error && res.status === 0) {
      return {
        ok: true,
        command: cmd,
        version: String(res.stdout || res.stderr || '').trim().split(/\r?\n/)[0],
        error: '',
      }
    }
  }

  return {
    ok: false,
    command: '',
    version: '',
    error:
      'cloudflared executable not found. Install via `winget install --id Cloudflare.cloudflared` (Windows) or set CLOUDFLARED_PATH in backend/.env.',
  }
}

export function probeHealthReady(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(false)
        try {
          const parsed = JSON.parse(body)
          resolve(parsed?.status === 'ready')
        } catch {
          resolve(false)
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.on('error', () => resolve(false))
  })
}

export async function waitForBackendReady({
  url,
  timeoutMs = 30000,
  intervalMs = 200,
  isBackendAlive = () => true,
  probe = probeHealthReady,
} = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isBackendAlive()) {
      throw new Error('Backend process exited before becoming ready.')
    }
    if (await probe(url)) {
      return true
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for backend readiness at ${url}.`)
}

export function probeJsonHealth(url, { timeoutMs = 2000, expectStatusOk = false, lookup = null } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const done = (out) => {
      if (settled) return
      settled = true
      resolve(out)
    }
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      return done({ ok: false, error: 'Invalid health URL.' })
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
          return done({ ok: false, error: `HTTP ${res.statusCode}` })
        }
        if (!expectStatusOk) {
          return done({ ok: true, error: '' })
        }
        try {
          const data = JSON.parse(body)
          const ok = data?.status === 'ok' && data?.service === 'attendance-gateway'
          return done({ ok, error: ok ? '' : 'Unexpected health JSON.' })
        } catch {
          return done({ ok: false, error: 'Invalid JSON.' })
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      done({ ok: false, error: 'Timeout' })
    })
    req.on('error', (err) => done({ ok: false, error: err?.code || err?.message || 'Unreachable' }))
  })
}

export async function waitForHealthCheck({
  url,
  timeoutMs = 30000,
  intervalMs = 400,
  expectStatusOk = true,
  isAlive = () => true,
  probe = probeJsonHealth,
  lookup = null,
} = {}) {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    if (!isAlive()) {
      throw new Error(`Process exited before ${url} became healthy.`)
    }
    const res = await probe(url, { timeoutMs: 3500, expectStatusOk, lookup })
    if (res.ok) return true
    lastErr = res.error || ''
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for ${url} (${lastErr || 'timeout'}).`)
}

export async function verifyQuickTunnelPublicReadiness({
  candidateOrigin,
  gatewayHealthUrl,
  isAlive = () => true,
  dnsTimeoutMs = 45000,
  httpTimeoutMs = 25000,
} = {}) {
  // 1. Re-verify local attendance gateway before touching public DNS/HTTPS
  const localGw = await probeJsonHealth(gatewayHealthUrl, { timeoutMs: 2000, expectStatusOk: true })
  if (!localGw.ok) {
    throw new Error(`Local attendance gateway check failed (${localGw.error || 'unreachable'}).`)
  }

  const host = new URL(candidateOrigin).hostname
  console.log(`[Attendance] Waiting for Quick Tunnel DNS propagation (${host})...`)

  // 2. Poll public DNS (1.1.1.1 / 8.8.8.8) with bounded backoff WITHOUT calling system dns.lookup early
  //    so Windows Dnscache does not cache a premature negative NXDOMAIN response.
  const dnsDeadline = Date.now() + dnsTimeoutMs
  const backoffs = [2000, 2500, 3000, 4000, 5000]
  let attempt = 0
  let pubDns = { ok: false, addresses: [], family: 4, error: 'ENOTFOUND' }
  while (Date.now() < dnsDeadline) {
    if (!isAlive()) {
      throw new Error('Cloudflare Quick Tunnel exited before DNS propagated.')
    }
    pubDns = await resolvePublicDns(host)
    if (pubDns.ok) break
    const delay = backoffs[Math.min(attempt, backoffs.length - 1)]
    attempt += 1
    await new Promise((r) => setTimeout(r, delay))
  }

  if (!pubDns.ok) {
    const diag = await diagnoseDns(host)
    throw new Error(
      `DNS resolution failed for ${host} (system DNS: ${diag.systemError || 'ENOTFOUND'}, public DNS 1.1.1.1/8.8.8.8: ${diag.publicError || 'ENOTFOUND'}).`,
    )
  }

  // 3. Compare system DNS vs public DNS for diagnostics and provide fallback lookup if local cache lags
  const diag = await diagnoseDns(host)
  let lookup = null
  if (!diag.systemOk) {
    console.warn(
      `[Attendance] DNS diagnostic: system DNS returned ${diag.systemError || 'ENOTFOUND'} while public DNS (1.1.1.1/8.8.8.8) resolved ${host} -> ${pubDns.addresses[0]}; using verified public DNS fallback.`,
    )
    lookup = createPublicFallbackLookup(host, pubDns.addresses, pubDns.family)
  } else {
    console.log(`[Attendance] DNS resolved (${host} -> ${diag.systemAddress}).`)
  }

  // 4. Verify actual HTTPS /health/attendance response through the tunnel
  console.log(`[Attendance] Verifying public health at ${candidateOrigin}/health/attendance...`)
  await waitForHealthCheck({
    url: `${candidateOrigin}/health/attendance`,
    timeoutMs: httpTimeoutMs,
    intervalMs: 2000,
    expectStatusOk: true,
    isAlive,
    lookup,
  })
}

export function findRunningCloudflaredTunnels(gatewayPort = 5080) {
  const target = `127.0.0.1:${gatewayPort}`
  if (process.platform === 'win32') {
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'cloudflared' -and $_.CommandLine -match '${gatewayPort}' } | Select-Object -ExpandProperty ProcessId`
    const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3500,
    })
    return String(out.stdout || '')
      .split(/\r?\n/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
  }
  const out = spawnSync('pgrep', ['-f', `cloudflared.*${target}`], { encoding: 'utf8' })
  return String(out.stdout || '')
    .split(/\r?\n/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
}

function pipePrefixed(stream, prefixResolver, isErrorStream = false) {
  if (!stream) return
  let buf = ''
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    const lines = buf.split(/\r?\n/)
    buf = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trimEnd()
      if (!line.trim()) continue
      const prefix = typeof prefixResolver === 'function' ? prefixResolver(line) : prefixResolver
      if (!prefix) continue
      const out = `${prefix} ${line}`
      if (isErrorStream) console.error(out)
      else console.log(out)
    }
  })
  stream.on('end', () => {
    const line = buf.trim()
    if (!line) return
    const prefix = typeof prefixResolver === 'function' ? prefixResolver(line) : prefixResolver
    if (!prefix) return
    if (isErrorStream) console.error(`${prefix} ${line}`)
    else console.log(`${prefix} ${line}`)
  })
}

const runNode = (file, args = [], extraOpts = {}) =>
  spawn(process.execPath, [file, ...args], { stdio: 'pipe', windowsHide: true, ...extraOpts })

function runInitPrefixed() {
  return new Promise((resolve, reject) => {
    const child = runNode('backend/scripts/init.js')
    pipePrefixed(child.stdout, '[MySQL]')
    pipePrefixed(child.stderr, '[MySQL]', true)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Database initialization failed (exit ${code}).`)),
    )
  })
}

function runViteBuildPrefixed() {
  return new Promise((resolve, reject) => {
    const child = runNode('node_modules/vite/bin/vite.js', ['build', 'frontend'])
    pipePrefixed(child.stdout, '[Frontend]')
    pipePrefixed(child.stderr, '[Frontend]', true)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`Frontend build failed (exit ${code}).`)),
    )
  })
}

async function startCloudflaredTunnel({ command, gatewayPort, timeoutMs = 35000 }) {
  const proc = spawn(command, ['tunnel', '--url', `http://127.0.0.1:${gatewayPort}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let exited = false
  let exitCode = null
  const recentLogs = []
  let resolveUrl
  let rejectUrl
  const urlPromise = new Promise((res, rej) => {
    resolveUrl = res
    rejectUrl = rej
  })
  let resolved = false
  let registered = false
  const registeredCallbacks = []

  const handleChunk = (buf) => {
    const text = buf.toString('utf8')
    for (const line of text.split(/\r?\n/)) {
      const clean = line.trim()
      if (!clean) continue
      recentLogs.push(clean)
      if (recentLogs.length > 20) recentLogs.shift()
      if (/Registered tunnel connection/i.test(clean)) {
        registered = true
        console.log(`[Cloudflare] ${clean.replace(/^\S+Z\s+/, '')}`)
        while (registeredCallbacks.length) registeredCallbacks.shift()()
      } else if (/ERR|failed|error/i.test(clean) && !/Cannot determine default origin certificate/i.test(clean)) {
        console.error(`[Cloudflare] ${clean.replace(/^\S+Z\s+/, '')}`)
      }
      const url = parseCloudflaredUrl(clean)
      if (url && !resolved) {
        resolved = true
        console.log(`[Cloudflare] Quick Tunnel URL generated: ${url}`)
        resolveUrl(url)
      }
    }
  }

  proc.stdout.on('data', handleChunk)
  proc.stderr.on('data', handleChunk)
  proc.on('exit', (code) => {
    exited = true
    exitCode = code
    if (!resolved) {
      resolved = true
      rejectUrl(
        new Error(
          `cloudflared exited with code ${code} before providing a Quick Tunnel URL.${recentLogs.length ? ' Last output: ' + recentLogs.slice(-3).join(' | ') : ''}`,
        ),
      )
    }
  })

  const timer = setTimeout(() => {
    if (!resolved) {
      resolved = true
      rejectUrl(new Error(`Timed out after ${timeoutMs}ms waiting for Cloudflare Quick Tunnel URL.`))
    }
  }, timeoutMs)

  try {
    const publicOrigin = await urlPromise
    clearTimeout(timer)
    const waitRegistered = () =>
      registered || exited
        ? Promise.resolve()
        : new Promise((res) => {
            const t = setTimeout(res, 6000)
            registeredCallbacks.push(() => {
              clearTimeout(t)
              res()
            })
          })
    return { proc, publicOrigin, waitRegistered, isExited: () => exited, getExitCode: () => exitCode }
  } catch (err) {
    clearTimeout(timer)
    try {
      proc.kill()
    } catch {}
    throw err
  }
}

function killTreeSafely(child) {
  if (!child || child.killed || child.exitCode !== null) return
  try {
    child.kill()
  } catch {}
}

function forceKillTreeWindows(pid) {
  if (!pid || process.platform !== 'win32') return
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 2500,
    })
  } catch {}
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const localOnly = args.has('--local')

  try {
    const target = assertSafeDevelopmentDatabase()
    console.log(`[Startup] Database target: ${target.database || '(default)'}`)
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }

  const host = (process.env.HOST || '127.0.0.1').trim() || '127.0.0.1'
  const port = Number(process.env.PORT || 5000)
  const gatewayPort = Number(process.env.ATTENDANCE_GATEWAY_PORT || 5080)
  const readyUrl = `http://${host}:${port}/health/ready`
  const frontendUrl = 'http://127.0.0.1:5173/'
  const gatewayHealthUrl = `http://127.0.0.1:${gatewayPort}/health/attendance`

  // Prevent duplicate DuesPilot instances on 5000, 5173, 5080
  const conflicts = []
  if (await probeHealthReady(readyUrl, 800)) conflicts.push(`Backend API (port ${port})`)
  if ((await probeJsonHealth(frontendUrl, { timeoutMs: 800, expectStatusOk: false })).ok) {
    conflicts.push('Frontend Vite (port 5173)')
  }
  if (!localOnly && (await probeJsonHealth(gatewayHealthUrl, { timeoutMs: 800, expectStatusOk: true })).ok) {
    conflicts.push(`Attendance gateway (port ${gatewayPort})`)
  }
  if (!localOnly) {
    const existingCf = findRunningCloudflaredTunnels(gatewayPort)
    if (existingCf.length) {
      conflicts.push(`cloudflared tunnel (PID ${existingCf.join(', ')})`)
    }
  }
  if (conflicts.length) {
    console.error(
      `[Startup] Another DuesPilot instance or process is already running on: ${conflicts.join(', ')}. Stop existing services before starting.`,
    )
    process.exit(1)
  }

  // 1. MySQL check & schema initialization
  try {
    await runInitPrefixed()
  } catch (err) {
    console.error('[MySQL]', err.message)
    process.exit(1)
  }

  const children = []
  let backendChild = null
  let viteChild = null
  let gatewayChild = null
  let cloudflaredState = null
  let healthInterval = null
  let stopping = false
  let gatewayHealthy = false
  let tunnelConnected = false
  let activeOrigin = ''
  let lastHealthyAt = ''
  let tunnelError = ''
  let tunnelRestartAttempts = 0
  let whatsappStatusLabel = 'Initializing'

  const sendRuntime = (patch = {}) => {
    const payload = {
      type: 'attendance_runtime',
      publicOrigin: patch.publicOrigin ?? activeOrigin,
      gatewayHealthy: patch.gatewayHealthy ?? gatewayHealthy,
      tunnelConnected: patch.tunnelConnected ?? tunnelConnected,
      lastCheckedAt: new Date().toISOString(),
      ...(patch.lastHealthyAt ? { lastHealthyAt: patch.lastHealthyAt } : {}),
      lastError: patch.lastError ?? tunnelError,
    }
    for (const child of [backendChild, gatewayChild]) {
      if (!child || !child.connected) continue
      try {
        child.send(payload)
      } catch {}
    }
  }

  function stop(code = 0) {
    if (stopping) return
    stopping = true
    console.log('\n[Startup] Shutting down DuesPilot services gracefully...')
    if (healthInterval) {
      clearInterval(healthInterval)
      healthInterval = null
    }
    if (backendChild && backendChild.connected) {
      try {
        backendChild.send('shutdown')
      } catch {}
    }
    if (gatewayChild && gatewayChild.connected) {
      try {
        gatewayChild.send('shutdown')
      } catch {}
    }
    for (const child of [viteChild, cloudflaredState?.proc, gatewayChild, ...children]) {
      if (child && child !== backendChild) killTreeSafely(child)
    }

    const timer = setTimeout(() => {
      for (const child of [viteChild, cloudflaredState?.proc, gatewayChild, backendChild]) {
        if (child && child.exitCode === null) {
          if (process.platform === 'win32') forceKillTreeWindows(child.pid)
          else killTreeSafely(child)
        }
      }
      process.exit(code)
    }, 3500)

    if (backendChild && backendChild.exitCode === null) {
      backendChild.once('exit', () => {
        for (const child of [viteChild, cloudflaredState?.proc, gatewayChild]) {
          if (child && child.exitCode === null) killTreeSafely(child)
        }
        clearTimeout(timer)
        process.exit(code)
      })
    } else {
      clearTimeout(timer)
      process.exit(code)
    }
  }

  process.on('SIGINT', () => stop(0))
  process.on('SIGTERM', () => stop(0))

  const rawDotenvOrigin = String(process.env.ATTENDANCE_PUBLIC_ORIGIN || '').trim()
  const stableDotenvOrigin = /\.trycloudflare\.com/i.test(rawDotenvOrigin) ? '' : rawDotenvOrigin

  // 2. Unified mode: start attendance gateway + Cloudflare Quick Tunnel (non-fatal fallback on failure)
  if (!localOnly) {
    try {
      if (!existsSync(new URL('../frontend/dist/index.html', import.meta.url))) {
        console.log('[Frontend] Building production assets for attendance gateway...')
        await runViteBuildPrefixed()
      }
      console.log(`[Gateway] Starting restricted attendance gateway on http://127.0.0.1:${gatewayPort}...`)
      gatewayChild = runNode('backend/attendanceGateway.js', [], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: {
          ...process.env,
          ATTENDANCE_PUBLIC_ORIGIN: stableDotenvOrigin,
          ATTENDANCE_RUNTIME_MANAGED: 'true',
        },
      })
      pipePrefixed(gatewayChild.stdout, '[Gateway]')
      pipePrefixed(gatewayChild.stderr, '[Gateway]', true)
      let gatewayAlive = true
      children.push(gatewayChild)
      gatewayChild.on('exit', (code) => {
        gatewayAlive = false
        gatewayHealthy = false
        if (!stopping) {
          console.error(`[Gateway] Attendance gateway exited unexpectedly (code ${code ?? 1}).`)
          tunnelConnected = false
          tunnelError = 'Attendance gateway stopped unexpectedly.'
          sendRuntime({ gatewayHealthy: false, tunnelConnected: false, lastError: tunnelError })
        }
      })

      await waitForHealthCheck({
        url: gatewayHealthUrl,
        timeoutMs: 15000,
        intervalMs: 250,
        expectStatusOk: true,
        isAlive: () => gatewayAlive && !stopping,
      })
      gatewayHealthy = true

      const cfCheck = resolveCloudflaredCommand()
      if (!cfCheck.ok) {
        tunnelError = cfCheck.error
        console.warn(`[Cloudflare] ${cfCheck.error}`)
        console.warn('[Attendance] Continuing startup in local fallback mode; mobile attendance links disabled.')
      } else {
        console.log(`[Cloudflare] Starting Quick Tunnel (${cfCheck.version})...`)
        const launchAndVerifyTunnel = async () => {
          const state = await startCloudflaredTunnel({
            command: cfCheck.command,
            gatewayPort,
            timeoutMs: 35000,
          })
          cloudflaredState = state
          try {
            await state.waitRegistered()
            await verifyQuickTunnelPublicReadiness({
              candidateOrigin: state.publicOrigin,
              gatewayHealthUrl,
              isAlive: () => !state.isExited() && !stopping && gatewayAlive,
            })
            return state
          } catch (err) {
            try {
              killTreeSafely(state.proc)
            } catch {}
            if (cloudflaredState === state) cloudflaredState = null
            throw err
          }
        }

        try {
          try {
            cloudflaredState = await launchAndVerifyTunnel()
          } catch (firstErr) {
            if (stopping || !gatewayAlive) throw firstErr
            console.warn(`[Cloudflare] Initial tunnel check failed (${firstErr.message}). Retrying once with a fresh replacement tunnel...`)
            await new Promise((r) => setTimeout(r, 2000))
            if (stopping || !gatewayAlive) throw firstErr
            cloudflaredState = await launchAndVerifyTunnel()
          }

          activeOrigin = cloudflaredState.publicOrigin
          tunnelConnected = true
          lastHealthyAt = new Date().toISOString()
          tunnelError = ''
          sendRuntime({
            publicOrigin: activeOrigin,
            gatewayHealthy: true,
            tunnelConnected: true,
            lastHealthyAt,
            lastError: '',
          })

          const attachTunnelMonitor = (state) => {
            state.proc.on('exit', async (code) => {
              if (stopping || cloudflaredState !== state) return
              tunnelConnected = false
              tunnelError = `Cloudflare Quick Tunnel exited (code ${code ?? 'unknown'}). Attempting recovery...`
              console.warn(`[Cloudflare] ${tunnelError}`)
              sendRuntime({
                publicOrigin: activeOrigin,
                gatewayHealthy,
                tunnelConnected: false,
                lastError: tunnelError,
              })
              if (tunnelRestartAttempts >= 3) {
                tunnelError = 'Cloudflare Quick Tunnel disconnected and exhausted retry limit. Restart npm run dev to recover.'
                console.error(`[Cloudflare] ${tunnelError}`)
                sendRuntime({ publicOrigin: '', gatewayHealthy, tunnelConnected: false, lastError: tunnelError })
                return
              }
              const delayMs = [2000, 5000, 10000][tunnelRestartAttempts] || 10000
              tunnelRestartAttempts += 1
              await new Promise((r) => setTimeout(r, delayMs))
              if (stopping || !gatewayHealthy) return
              try {
                const next = await launchAndVerifyTunnel()
                attachTunnelMonitor(next)
                activeOrigin = next.publicOrigin
                tunnelConnected = true
                tunnelRestartAttempts = 0
                lastHealthyAt = new Date().toISOString()
                tunnelError = ''
                sendRuntime({
                  publicOrigin: activeOrigin,
                  gatewayHealthy: true,
                  tunnelConnected: true,
                  lastHealthyAt,
                  lastError: '',
                })
                console.log(`[Attendance] Tunnel recovered -> ${activeOrigin}/attendance`)
              } catch (err) {
                tunnelConnected = false
                tunnelError = err.message
                console.error(`[Cloudflare] Tunnel recovery failed: ${err.message}`)
                sendRuntime({ publicOrigin: '', gatewayHealthy, tunnelConnected: false, lastError: tunnelError })
              }
            })
          }
          attachTunnelMonitor(cloudflaredState)
        } catch (err) {
          tunnelConnected = false
          activeOrigin = ''
          tunnelError = err.message
          console.warn(`[Cloudflare] Tunnel setup failed: ${err.message}`)
          console.warn('[Attendance] Main application will continue running; mobile attendance links disabled.')
          try {
            cloudflaredState?.proc?.kill()
          } catch {}
          cloudflaredState = null
        }
      }
    } catch (err) {
      gatewayHealthy = false
      tunnelConnected = false
      activeOrigin = ''
      tunnelError = err.message
      console.warn(`[Gateway] Attendance gateway unavailable: ${err.message}`)
      console.warn('[Attendance] Main application will continue running; mobile attendance links disabled.')
    }
  } else {
    tunnelError = 'Started in local-only mode (npm run dev:local) without a public tunnel.'
  }

  if (stopping) return

  // 3. Start Backend with verified runtime ATTENDANCE_PUBLIC_ORIGIN (never trusting stale .env trycloudflare URLs)
  const injectedOrigin = localOnly ? stableDotenvOrigin : activeOrigin

  backendChild = runNode('backend/server.js', [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ATTENDANCE_PUBLIC_ORIGIN: injectedOrigin,
      ATTENDANCE_RUNTIME_MANAGED: localOnly ? 'false' : 'true',
    },
  })
  const backendPrefix = (line) => (/whatsapp/i.test(line) ? '[WhatsApp]' : '[Backend]')
  pipePrefixed(backendChild.stdout, backendPrefix)
  pipePrefixed(backendChild.stderr, backendPrefix, true)
  backendChild.on('message', (msg) => {
    if (msg && typeof msg === 'object' && msg.type === 'whatsapp_status' && msg.statusLabel) {
      whatsappStatusLabel = msg.statusLabel
    }
  })

  let backendAlive = true
  children.push(backendChild)
  backendChild.on('exit', (code) => {
    backendAlive = false
    if (!stopping) stop(code || 1)
  })

  try {
    await waitForBackendReady({
      url: readyUrl,
      timeoutMs: 30000,
      intervalMs: 200,
      isBackendAlive: () => backendAlive && !stopping,
    })
  } catch (err) {
    console.error('[Backend] Startup failed:', err.message)
    stop(1)
    return
  }

  if (!localOnly) {
    sendRuntime({
      publicOrigin: activeOrigin,
      gatewayHealthy,
      tunnelConnected,
      ...(lastHealthyAt ? { lastHealthyAt } : {}),
      lastError: tunnelError,
    })
  }

  if (stopping) return

  // 4. Start Vite frontend
  viteChild = runNode('node_modules/vite/bin/vite.js', [
    'frontend',
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
  ])
  pipePrefixed(viteChild.stdout, '[Frontend]')
  pipePrefixed(viteChild.stderr, '[Frontend]', true)
  children.push(viteChild)
  viteChild.on('exit', (code) => {
    if (!stopping) stop(code || 0)
  })

  await waitForHealthCheck({
    url: frontendUrl,
    timeoutMs: 15000,
    intervalMs: 250,
    expectStatusOk: false,
    isAlive: () => !stopping,
  }).catch(() => {})

  // Brief settle for initial IPC whatsapp_status
  await new Promise((r) => setTimeout(r, 250))

  console.log('')
  console.log('============================================================')
  console.log(` DuesPilot Ready (${localOnly ? 'Local-Only Mode' : 'Unified Development Mode'})`)
  console.log(' [MySQL]      Connected & schema ready')
  console.log(` [Backend]    http://${host}:${port}`)
  console.log(' [Frontend]   http://127.0.0.1:5173')
  console.log(
    localOnly
      ? ' [Gateway]    Disabled (--local)'
      : ` [Gateway]    http://127.0.0.1:${gatewayPort} (${gatewayHealthy ? 'Online' : 'Offline'})`,
  )
  console.log(
    ` [Attendance] ${tunnelConnected && activeOrigin ? `Ready (${activeOrigin}/attendance)` : `Unavailable (${tunnelError || 'no public HTTPS tunnel'})`}`,
  )
  console.log(` [WhatsApp]   ${whatsappStatusLabel}`)
  console.log('============================================================')
  console.log('')

  // 5. Periodic tunnel health monitor in unified mode
  if (!localOnly) {
    healthInterval = setInterval(async () => {
      if (stopping || !activeOrigin) return
      const [gw, pub] = await Promise.all([
        probeJsonHealth(gatewayHealthUrl, { timeoutMs: 1500, expectStatusOk: true }),
        probeHealthEndpoint(`${activeOrigin}/health/attendance`, 3500),
      ])
      gatewayHealthy = gw.ok
      tunnelConnected = pub.ok
      if (pub.ok) {
        lastHealthyAt = new Date().toISOString()
        tunnelError = ''
      } else {
        tunnelError = pub.error || 'Public attendance endpoint unreachable.'
      }
      sendRuntime({
        publicOrigin: activeOrigin,
        gatewayHealthy,
        tunnelConnected,
        ...(pub.ok ? { lastHealthyAt } : {}),
        lastError: tunnelError,
      })
    }, 15000)
    if (typeof healthInterval.unref === 'function') healthInterval.unref()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
