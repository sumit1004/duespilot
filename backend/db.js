import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { fileURLToPath } from 'node:url'
dotenv.config({ path: fileURLToPath(new URL('.env', import.meta.url)), quiet: true })
export const env = process.env
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
export function getDatabaseConfig({ includeDatabase = true } = {}) {
  const host = (env.DB_HOST || '127.0.0.1').trim()
  const port = Number(env.DB_PORT || 3306)
  const user = (env.DB_USER || 'duespilot_user').trim()
  const databaseName = (env.DB_NAME || 'duespilot').trim()
  const config = {
    host,
    port,
    user,
    password: env.DB_PASSWORD ?? '',
    ...(includeDatabase ? { database: databaseName } : {}),
  }
  if (env.DB_SERVER_PUBLIC_KEY_FILE) {
    config.serverPublicKey = readFileSync(env.DB_SERVER_PUBLIC_KEY_FILE, 'utf8')
  } else if (env.DB_SSL === 'true') {
    config.ssl = {
      ...(env.DB_SSL_CA ? { ca: readFileSync(env.DB_SSL_CA, 'utf8') } : {}),
      rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
    }
  } else if (
    env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true' ||
    (env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL !== 'false' && LOOPBACK_HOSTS.has(host.toLowerCase()))
  ) {
    // Allow caching_sha2_password public key retrieval on local loopback when no key file or TLS is set.
    config.allowPublicKeyRetrieval = true
  }
  return config
}
export function describeDatabaseError(err) {
  const cfg = getDatabaseConfig()
  const code = err?.code || ''
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH'].includes(code)) {
    return (
      `Cannot reach MySQL Server at ${cfg.host}:${cfg.port} (${code}). ` +
      'Start your MySQL Server service and verify DB_HOST and DB_PORT in backend/.env.'
    )
  }
  if (['ER_ACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR'].includes(code)) {
    return (
      `MySQL authentication failed for user '${cfg.user}' on ${cfg.host}:${cfg.port}. ` +
      'Verify DB_USER and DB_PASSWORD in backend/.env.'
    )
  }
  if (code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') {
    return (
      `MySQL caching_sha2_password requires TLS (DB_SSL=true) or DB_SERVER_PUBLIC_KEY_FILE for ${cfg.host}:${cfg.port}.`
    )
  }
  if (code === 'ER_BAD_DB_ERROR') {
    return (
      `Configured database '${cfg.database}' does not exist on ${cfg.host}:${cfg.port}. ` +
      'Run `npm run db:init` or create the schema in MySQL Workbench.'
    )
  }
  if (code === 'ER_DBACCESS_DENIED_ERROR') {
    return (
      `MySQL user '${cfg.user}' lacks access to database '${cfg.database}'. ` +
      'Grant privileges in MySQL Workbench.'
    )
  }
  return `MySQL connection error (${code || err?.message || 'unknown error'}).`
}
const database = getDatabaseConfig()
export const pool = mysql.createPool({
  ...database,
  connectionLimit: 16,
  dateStrings: true,
  timezone: 'Z',
  charset: 'utf8mb4',
  keepAliveInitialDelay: 10000,
})
// mysql2's timezone option controls JS conversion. Set the MySQL session clock too.
pool.pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"))
export async function query(sql, params = [], db = pool) {
  const [rows] = await db.execute(sql, params)
  return rows
}
export async function one(sql, params = [], db = pool) {
  return (await query(sql, params, db))[0]
}
export async function tx(fn) {
  const db = await pool.getConnection()
  try {
    await db.beginTransaction()
    const result = await fn(db)
    await db.commit()
    return result
  } catch (e) {
    await db.rollback()
    throw e
  } finally {
    db.release()
  }
}
export function boundedLockKey(key) {
  const raw = String(key || '').trim()
  if (!raw) throw Error('Advisory lock key is required.')
  if (raw.length <= 64) return raw
  const colonIdx = raw.lastIndexOf(':')
  const prefix = colonIdx > 0 && colonIdx <= 20 ? raw.slice(0, colonIdx) : 'duespilot:lock'
  const hash = createHash('sha256').update(raw).digest('base64url')
  return `${prefix}:${hash}`.slice(0, 64)
}
export function getWhatsAppLockName(workspaceId, messageId, scope = 'in') {
  const wsId = Number(workspaceId)
  if (!Number.isInteger(wsId) || wsId <= 0) throw Error('Valid numeric workspace ID is required for lock.')
  const msgKey = String(messageId || '').trim()
  if (!msgKey) throw Error('WhatsApp provider message ID is required for lock.')
  const safeScope = scope === 'ops' ? 'ops' : 'in'
  const key = JSON.stringify([String(wsId), msgKey])
  const hash = createHash('sha256').update(key).digest('base64url')
  return `duespilot:wa-${safeScope}:${hash}`
}
export async function exclusive(key, fn) {
  // Long model and mailbox waits must leave pool connections available for transactions.
  const lockKey = boundedLockKey(key)
  const db = await mysql.createConnection(database)
  let acquired = false
  let releaseFailed = false
  try {
    const lock = await one('SELECT GET_LOCK(?,0) acquired', [lockKey], db)
    if (Number(lock?.acquired) !== 1) throw fail(409, 'Work is already in progress.')
    acquired = true
    return await fn()
  } finally {
    if (acquired) {
      try {
        await db.execute('SELECT RELEASE_LOCK(?)', [lockKey])
      } catch {
        releaseFailed = true
      }
    }
    if (releaseFailed) {
      db.destroy()
    } else {
      await db.end().catch(() => db.destroy())
    }
  }
}
export function fail(status, message) {
  return Object.assign(new Error(message), { status, expose: true })
}
export function requireThat(condition, status, message) {
  if (!condition) throw fail(status, message)
}
export async function activity(db, b, i, tool, summary, run = null, args = null, result = null) {
  await query(
    'INSERT INTO agent_actions(business_id,invoice_id,tool,summary,run_id,arguments,result) VALUES(?,?,?,?,?,?,?)',
    [b, i, tool, summary.slice(0, 1000), run, JSON.stringify(args), JSON.stringify(result)],
    db,
  )
}
