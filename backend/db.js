import { readFileSync } from 'node:fs'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { fileURLToPath } from 'node:url'
dotenv.config({ path: fileURLToPath(new URL('.env', import.meta.url)), quiet: true })
export const env = process.env
const database =
  env.LOCAL_MYSQL_INSTANCE === 'true'
    ? {
        host: '127.0.0.1',
        port: Number(env.DUESPILOT_LOCAL_PORT || 33317),
        database: 'duespilot',
        ...JSON.parse(
          readFileSync(new URL('../.local/mysql/client.json', import.meta.url), 'utf8'),
        ),
        serverPublicKey: readFileSync(
          new URL('../.local/mysql/data/public_key.pem', import.meta.url),
          'utf8',
        ),
      }
    : {
        host: env.DB_HOST || '127.0.0.1',
        port: Number(env.DB_PORT || 3306),
        user: env.DB_USER || 'duespilot_user',
        password: env.DB_PASSWORD,
        database: env.DB_NAME || 'duespilot',
        ...(env.DB_SERVER_PUBLIC_KEY_FILE
          ? { serverPublicKey: readFileSync(env.DB_SERVER_PUBLIC_KEY_FILE, 'utf8') }
          : {}),
      }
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
export async function exclusive(key, fn) {
  // Long model and mailbox waits must leave pool connections available for transactions.
  const db = await mysql.createConnection(database)
  try {
    const lock = await one('SELECT GET_LOCK(?,0) acquired', [key], db)
    if (!lock.acquired) throw fail(409, 'Work is already in progress.')
    return await fn()
  } finally {
    await db.end()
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
