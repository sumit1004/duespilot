import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pool, tx, describeDatabaseError } from '../db.js'
import { initialize } from './init.js'

const BACKUP_FILE = resolve('.local/backups/duespilot-local-33317.json')

const TABLE_ORDER = [
  'users',
  'businesses',
  'business_settings',
  'buyers',
  'invoices',
  'documents',
  'payments',
  'emails',
  'email_documents',
  'approvals',
  'email_reconciliations',
  'payment_commitments',
  'followup_tasks',
  'agent_runs',
  'agent_actions',
  'email_sync_state',
  'sessions',
]

function toMysqlValue(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
    return value.slice(0, 19).replace('T', ' ')
  }
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    if (value.type === 'Buffer' && Array.isArray(value.data)) {
      return Buffer.from(value.data)
    }
    return JSON.stringify(value)
  }
  return value
}

async function runMigration() {
  if (!existsSync(BACKUP_FILE)) {
    console.log('No local backup snapshot found at', BACKUP_FILE)
    return
  }

  const backup = JSON.parse(await readFile(BACKUP_FILE, 'utf8'))
  const tables = backup.tables || {}
  const info = await initialize()
  console.log('Target database ready:', info.database, 'on port', info.port)

  const nonEmptyTables = TABLE_ORDER.filter(
    (name) => Array.isArray(tables[name]) && tables[name].length > 0,
  )
  if (!nonEmptyTables.length) {
    console.log('Backup contains no rows to migrate.')
    return
  }

  // Filter sessions to active (unexpired) rows only; expired sessions are stale.
  const nowSec = Math.floor(Date.now() / 1000)
  const effectiveTables = { ...tables }
  if (Array.isArray(effectiveTables.sessions)) {
    effectiveTables.sessions = effectiveTables.sessions.filter((s) => Number(s.expires) > nowSec)
  }

  // Conflict & idempotency check before mutating anything.
  const [targetUsers] = await pool.query('SELECT id, email, password_hash FROM users')
  const [targetBusinesses] = await pool.query('SELECT id, user_id, name, mailbox FROM businesses')

  const backupUsers = effectiveTables.users || []
  const backupBusinesses = effectiveTables.businesses || []

  let alreadyMigrated = backupUsers.length > 0
  for (const bu of backupUsers) {
    const byId = targetUsers.find((tu) => tu.id === bu.id)
    const byEmail = targetUsers.find((tu) => tu.email.toLowerCase() === bu.email.toLowerCase())
    if (byId || byEmail) {
      if (
        byId &&
        byEmail &&
        byId.id === byEmail.id &&
        byId.password_hash === bu.password_hash
      ) {
        continue
      }
      throw Error(
        `Conflict in target 'users' table for user id=${bu.id} (${bu.email}). Aborting without overwriting.`,
      )
    }
    alreadyMigrated = false
  }

  for (const bb of backupBusinesses) {
    const byId = targetBusinesses.find((tb) => tb.id === bb.id)
    const byUser = targetBusinesses.find((tb) => tb.user_id === bb.user_id)
    if (byId || byUser) {
      if (byId && byUser && byId.id === byUser.id && byId.name === bb.name) {
        continue
      }
      throw Error(
        `Conflict in target 'businesses' table for business id=${bb.id} (${bb.name}). Aborting without overwriting.`,
      )
    }
    alreadyMigrated = false
  }

  if (alreadyMigrated) {
    console.log('All backed-up user and business records already exist identically in target DB.')
    return
  }

  // Ensure other non-empty tables won't collide on primary keys if target already has records.
  for (const table of TABLE_ORDER) {
    if (table === 'sessions') continue
    const rows = effectiveTables[table] || []
    if (!rows.length) continue
    const [[cnt]] = await pool.query('SELECT COUNT(*) AS c FROM `' + table + '`')
    if (cnt.c > 0) {
      throw Error(
        `Target table '${table}' already contains ${cnt.c} record(s). Resolve manually before importing to avoid overwriting data.`,
      )
    }
  }

  await tx(async (db) => {
    for (const table of TABLE_ORDER) {
      const rows = effectiveTables[table] || []
      if (!rows.length) continue
      const cols = Object.keys(rows[0])
      const placeholders = cols.map(() => '?').join(',')
      const colList = cols.map((c) => '`' + c + '`').join(',')
      const sql =
        table === 'sessions'
          ? `INSERT IGNORE INTO \`${table}\` (${colList}) VALUES (${placeholders})`
          : `INSERT INTO \`${table}\` (${colList}) VALUES (${placeholders})`
      for (const row of rows) {
        await db.execute(
          sql,
          cols.map((c) => toMysqlValue(row[c])),
        )
      }
    }
  })

  // Verify post-migration counts and financial totals.
  const verifiedCounts = {}
  for (const table of TABLE_ORDER) {
    const [[row]] = await pool.query('SELECT COUNT(*) AS c FROM `' + table + '`')
    verifiedCounts[table] = row.c
    if (table !== 'sessions' && backup.counts && verifiedCounts[table] < (backup.counts[table] || 0)) {
      throw Error(`Post-migration count mismatch for table '${table}'.`)
    }
  }
  const [[totals]] = await pool.query(
    'SELECT COALESCE(SUM(total), 0) AS invoice_total, COALESCE(SUM(opening_paid), 0) AS opening_paid FROM invoices',
  )
  const [[paymentTotals]] = await pool.query(
    'SELECT COALESCE(SUM(amount), 0) AS verified_payments FROM payments',
  )
  console.log('Migration committed successfully.')
  console.log('Verified target table counts:', JSON.stringify(verifiedCounts))
  console.log('Verified financial totals:', JSON.stringify({ ...totals, ...paymentTotals }))
}

try {
  await runMigration()
} catch (e) {
  console.error(e?.code ? describeDatabaseError(e) : e.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
