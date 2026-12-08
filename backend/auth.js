import session from 'express-session'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { query, one, env, requireThat, tx } from './db.js'
import { email, password } from './domain.js'
import { workspace } from './workspace.js'
import { demoApi, demoSessionMiddleware, demoProfileForBusiness } from './demo.js'
const lifetime = 7 * 86400000
class SessionStore extends session.Store {
  get(id, cb) {
    one('SELECT data FROM sessions WHERE session_id=? AND expires>UNIX_TIMESTAMP()', [id])
      .then((r) => cb(null, r ? JSON.parse(r.data) : null))
      .catch(cb)
  }
  set(id, v, cb) {
    query(
      'INSERT INTO sessions(session_id,expires,data) VALUES(?,?,?) ON DUPLICATE KEY UPDATE expires=VALUES(expires),data=VALUES(data)',
      [id, Math.ceil(new Date(v.cookie.expires).getTime() / 1000), JSON.stringify(v)],
    )
      .then(() => cb?.())
      .catch(cb)
  }
  destroy(id, cb) {
    query('DELETE FROM sessions WHERE session_id=?', [id])
      .then(() => cb?.())
      .catch(cb)
  }
}
const regenerate = (req) =>
  new Promise((ok, bad) => req.session.regenerate((e) => (e ? bad(e) : ok())))
const csrf = () => randomBytes(32).toString('hex')
async function signIn(req, owner) {
  await regenerate(req)
  Object.assign(req.session, owner, { csrf: csrf() })
  return profile(req)
}
async function profile(req) {
  if (req.demo) return demoProfileForBusiness(req.b, req.session.csrf)
  if (!req.session.user) return { user: null, csrf: req.session.csrf }
  const u = await one(
    'SELECT u.id,u.name,u.email,b.id business_id,b.name business,b.demo,w.timezone FROM users u JOIN businesses b ON b.user_id=u.id LEFT JOIN workforce_settings w ON w.business_id=b.id WHERE u.id=? AND b.id=? AND b.demo=0',
    [req.session.user, req.session.b],
  )
  if (u) u.timezone ||= env.APP_TIMEZONE || 'Asia/Kolkata'
  return { user: u || null, csrf: req.session.csrf }
}
function addAllowedOrigin(origins, rawUrl) {
  if (!rawUrl) return
  try {
    const url = new URL(String(rawUrl).trim())
    origins.add(url.origin)
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      const port = url.port ? `:${url.port}` : ''
      origins.add(`${url.protocol}//localhost${port}`)
      origins.add(`${url.protocol}//127.0.0.1${port}`)
    }
  } catch {}
}
export function auth(app) {
  requireThat(
    env.NODE_ENV !== 'production' || env.COOKIE_SECURE === 'true',
    500,
    'Production requires HTTPS and COOKIE_SECURE=true.',
  )
  requireThat(
    env.SESSION_SECRET?.length >= 32,
    500,
    'Set a random SESSION_SECRET of at least 32 characters.',
  )
  app.use(
    '/api',
    demoSessionMiddleware,
  )
  app.use(
    '/api',
    session({
      name: 'duespilot.sid',
      secret: env.SESSION_SECRET,
      store: new SessionStore(),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: env.COOKIE_SECURE === 'true',
        maxAge: lifetime,
      },
    }),
  )
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const origin = req.get('origin')
    const origins = new Set()
    addAllowedOrigin(origins, env.FRONTEND_URL || 'http://localhost:5173')
    addAllowedOrigin(origins, env.PUBLIC_BASE_URL)
    for (const extra of String(env.CORS_ORIGINS || '').split(',')) {
      addAllowedOrigin(origins, extra)
    }
    if (env.COOKIE_SECURE !== 'true') {
      const serverPort = Number(env.PORT) || 5000
      origins.add(`http://localhost:${serverPort}`)
      origins.add(`http://127.0.0.1:${serverPort}`)
    }
    if (origin && !origins.has(origin))
      return res.status(403).json({ error: 'Origin not allowed.' })
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      req.path !== '/demo/enter' &&
      (!req.session.csrf || req.get('X-CSRF-Token') !== req.session.csrf)
    )
      return res.status(403).json({ error: 'Session expired. Reload the page.' })
    next()
  })
  app.use('/api/demo', demoApi)
  app.get('/api/auth/me', async (req, res) => {
    req.session.csrf ||= csrf()
    res.json(await profile(req))
  })
  const limit = rateLimit({
    windowMs: 15 * 60000,
    limit: 50,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again later.' },
  })
  app.post('/api/auth/signup', limit, async (req, res) => {
    requireThat(!req.demo, 403, 'Create a normal account after exiting Demo Mode.')
    const v = z
      .object({
        name: z.string().trim().min(1).max(100),
        business: z.string().trim().min(1).max(150),
        email,
        password,
        confirm: z.string(),
      })
      .refine((v) => v.password === v.confirm, { message: 'Passwords must match.' })
      .parse(req.body)
    const hash = await bcrypt.hash(v.password, 12)
    const owner = await tx((db) => workspace(db, { ...v, hash }))
    res.status(201).json(await signIn(req, owner))
  })
  app.post('/api/auth/login', limit, async (req, res) => {
    requireThat(!req.demo, 403, 'Log in after exiting Demo Mode.')
    const v = z.object({ email, password: z.string().max(128) }).parse(req.body)
    const u = await one(
      'SELECT u.*,b.id b FROM users u JOIN businesses b ON b.user_id=u.id WHERE u.email=? AND b.demo=0',
      [v.email],
    )
    requireThat(
      u && (await bcrypt.compare(v.password, u.password_hash)),
      401,
      'Email or password is incorrect.',
    )
    res.json(await signIn(req, { user: u.id, b: u.b }))
  })
  app.use('/api', async (req, res, next) => {
    if (req.demo) {
      const row = await one('SELECT id FROM businesses WHERE id=? AND demo=1', [req.b])
      if (!row) return res.status(401).json({ error: 'Demo session expired.' })
      return next()
    }
    if (!req.session.user) return res.status(401).json({ error: 'Please sign in.' })
    if (
      !(await one('SELECT id FROM businesses WHERE id=? AND user_id=? AND demo=0', [
        req.session.b,
        req.session.user,
      ]))
    )
      return res.status(401).json({ error: 'Please sign in to your business account.' })
    req.b = req.session.b
    next()
  })
  app.use('/api', (req, res, next) => {
    if (
      req.demo &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      !req.path.startsWith('/demo/') &&
      !['/auth/logout', '/operations/copilot', '/workforce/assistant'].includes(req.path)
    )
      return res.status(403).json({ error: 'This action is disabled in Demo Mode.' })
    next()
  })
  app.post('/api/auth/logout', (req, res, next) =>
    req.demo
      ? res.clearCookie('duespilot.demo.sid').json({ ok: true, demoMode: false })
      : req.session.destroy((e) => (e ? next(e) : res.clearCookie('duespilot.sid').json({ ok: true }))),
  )
  app.post('/api/auth/change-password', limit, async (req, res) => {
    requireThat(!req.demo, 403, 'Password changes are disabled in Demo Mode.')
    const v = z.object({ current: z.string().max(128), password }).parse(req.body)
    const u = await one('SELECT * FROM users WHERE id=?', [req.session.user])
    requireThat(
      await bcrypt.compare(v.current, u.password_hash),
      403,
      'Current password is incorrect.',
    )
    const hash = await bcrypt.hash(v.password, 12)
    await tx(async (db) => {
      const update = await query(
        'UPDATE users SET password_hash=? WHERE id=? AND password_hash=?',
        [hash, u.id, u.password_hash],
        db,
      )
      requireThat(update.affectedRows, 409, 'Your password changed. Sign in again.')
      await query(
        "DELETE FROM sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(data,'$.user'))=?",
        [String(u.id)],
        db,
      )
    })
    res.json(await signIn(req, { user: u.id, b: req.b }))
  })
}
