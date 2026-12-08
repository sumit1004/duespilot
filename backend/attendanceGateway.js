import express from 'express'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ZodError } from 'zod'
import { env, query, pool, describeDatabaseError } from './db.js'
import { attendanceContext, locate } from './operations.js'
import { applyAttendanceRuntimeIpc } from './attendanceRuntime.js'

const DIST_DIR = fileURLToPath(new URL('../frontend/dist/', import.meta.url))
const ASSETS_DIR = path.join(DIST_DIR, 'assets')

export function createAttendanceGatewayApp() {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 'loopback')

  app.use(
    helmet({
      strictTransportSecurity: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          'upgrade-insecure-requests': null,
        },
      },
    }),
  )

  const apiLimiter = rateLimit({
    windowMs: 60000,
    limit: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attendance verification requests. Please wait a minute and retry.' },
  })

  app.use(express.json({ limit: '32kb' }))

  app.get('/health/attendance', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok', service: 'attendance-gateway' })
  })

  app.post('/api/attendance/context', apiLimiter, attendanceContext)
  app.post('/api/attendance/location', apiLimiter, locate)

  app.get(['/attendance', '/attendance/'], (req, res) => {
    const indexPath = path.join(DIST_DIR, 'index.html')
    if (!existsSync(indexPath)) {
      return res
        .status(503)
        .type('text/plain')
        .send('Frontend production bundle not built. Run npm run build first.')
    }
    res.set('Cache-Control', 'no-store').sendFile(indexPath)
  })

  app.get('/mark.svg', (req, res) => {
    const markPath = path.join(DIST_DIR, 'mark.svg')
    if (!existsSync(markPath)) return res.status(404).end()
    res.sendFile(markPath)
  })

  app.use(
    '/assets',
    express.static(ASSETS_DIR, { dotfiles: 'deny', index: false, fallthrough: false }),
  )

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' })
  })

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found.')
  })

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err)
    if (err instanceof ZodError) {
      return res.status(422).json({
        error: err.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(' — ')).join('. '),
      })
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON.' })
    }
    const status = err.status >= 400 && err.status <= 599 ? err.status : 500
    if (status === 500) {
      console.error('Attendance gateway request failed:', req.method, req.path, err.code || err.name)
    }
    res.status(status).json({
      error: status === 500 ? 'Attendance verification failed. Try again shortly.' : err.message,
    })
  })

  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await query('SELECT 1')
  } catch (e) {
    console.error(describeDatabaseError(e))
    await pool.end().catch(() => {})
    process.exit(1)
  }

  const host = '127.0.0.1'
  const port = Number(env.ATTENDANCE_GATEWAY_PORT || 5080)
  const app = createAttendanceGatewayApp()
  const server = app.listen(port, host, (err) => {
    if (err) {
      console.error('Attendance gateway startup failed:', err.code || err.message)
      pool.end().finally(() => process.exit(1))
      return
    }
    console.log(`DuesPilot attendance-only gateway listening on http://${host}:${port}`)
  })

  const stop = () => {
    server.close(async () => {
      await pool.end().catch(() => {})
      process.exit(0)
    })
  }
  process.on('message', (msg) => {
    if (msg === 'shutdown') stop()
    else if (msg && typeof msg === 'object' && msg.type === 'attendance_runtime') {
      applyAttendanceRuntimeIpc(msg)
    }
  })
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
