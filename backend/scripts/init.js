import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import mysql from 'mysql2/promise'
import { pool, getDatabaseConfig, describeDatabaseError } from '../db.js'

const escapeId = (name) => '`' + String(name).replace(/`/g, '``') + '`'

export async function ensureDatabase() {
  const cfg = getDatabaseConfig({ includeDatabase: false })
  const dbName = getDatabaseConfig({ includeDatabase: true }).database
  if (!dbName || dbName.length > 64 || /\0/.test(dbName)) {
    throw Object.assign(new Error('Invalid DB_NAME configured in backend/.env.'), {
      handled: true,
    })
  }
  const conn = await mysql.createConnection(cfg)
  try {
    await conn.query('SELECT 1')
    const [existing] = await conn.query(
      'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?',
      [dbName],
    )
    if (!existing.length) {
      try {
        await conn.query(`CREATE DATABASE IF NOT EXISTS ${escapeId(dbName)} CHARACTER SET utf8mb4`)
      } catch (e) {
        if (['ER_DBACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_ERROR'].includes(e?.code)) {
          console.error(
            `Database '${dbName}' does not exist and user '${cfg.user}' lacks CREATE DATABASE privileges.`,
          )
          console.error('Execute this SQL in MySQL Workbench, then retry:')
          console.error(`  CREATE DATABASE ${escapeId(dbName)} CHARACTER SET utf8mb4;`)
          console.error(
            `  GRANT ALL PRIVILEGES ON ${escapeId(dbName)}.* TO '${cfg.user}'@'${cfg.host}';`,
          )
          throw Object.assign(e, { handled: true })
        }
        throw e
      }
    }
    return { host: cfg.host, port: cfg.port, user: cfg.user, database: dbName }
  } finally {
    await conn.end()
  }
}

export async function initialize() {
  const info = await ensureDatabase()
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
  for (const statement of schema
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)) {
    await pool.query(statement)
  }
  return info
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Connecting to configured MySQL Server...')
  try {
    const info = await initialize()
    console.log('MySQL connected successfully.')
    console.log('Database:', info.database)
    console.log('MySQL port:', info.port)
    console.log('DuesPilot schema ready.')
  } catch (e) {
    if (!e?.handled) {
      console.error(describeDatabaseError(e))
    }
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
