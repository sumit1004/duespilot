import { spawn } from 'node:child_process'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import dotenv from 'dotenv'

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true })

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

const run = (file, args = []) =>
  spawn(process.execPath, [file, ...args], { stdio: 'inherit', windowsHide: true })

const once = (file) =>
  new Promise((resolve, reject) =>
    run(file).on('exit', (code) => (code === 0 ? resolve() : reject(Error(file + ' failed')))),
  )

async function main() {
  try {
    await once('backend/scripts/init.js')
  } catch {
    process.exit(1)
  }

  const host = (process.env.HOST || '127.0.0.1').trim() || '127.0.0.1'
  const port = Number(process.env.PORT || 5000)
  const readyUrl = `http://${host}:${port}/health/ready`

  if (await probeHealthReady(readyUrl, 800)) {
    console.error(
      `DuesPilot backend is already listening at ${readyUrl}. Stop the existing server before running npm run dev to avoid duplicate backend processes.`,
    )
    process.exit(1)
  }

  const children = []
  let stopping = false
  function stop(code) {
    if (stopping) return
    stopping = true
    for (const child of children) {
      try {
        child.kill()
      } catch {}
    }
    process.exit(code || 0)
  }

  process.on('SIGINT', () => stop(0))
  process.on('SIGTERM', () => stop(0))

  const backend = run('backend/server.js')
  let backendAlive = true
  children.push(backend)
  backend.on('exit', (code) => {
    backendAlive = false
    stop(code || 1)
  })

  try {
    await waitForBackendReady({
      url: readyUrl,
      timeoutMs: 30000,
      intervalMs: 200,
      isBackendAlive: () => backendAlive && !stopping,
    })
  } catch (err) {
    console.error('Startup failed:', err.message)
    stop(1)
    return
  }

  if (stopping) return

  const vite = run('node_modules/vite/bin/vite.js', [
    'frontend',
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
  ])
  children.push(vite)
  vite.on('exit', (code) => stop(code || 0))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
