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

const PAYMENT_COLUMN_MIGRATIONS = [
  ['currency', "ALTER TABLE payments ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'INR' AFTER amount"],
  [
    'payment_source',
    "ALTER TABLE payments ADD COLUMN payment_source VARCHAR(32) NOT NULL DEFAULT 'Manual' AFTER method",
  ],
  [
    'status',
    "ALTER TABLE payments ADD COLUMN status VARCHAR(24) NOT NULL DEFAULT 'Verified' AFTER payment_source",
  ],
  [
    'provider_payment_id',
    'ALTER TABLE payments ADD COLUMN provider_payment_id VARCHAR(64) NULL AFTER reference',
  ],
  [
    'provider_payment_link_id',
    'ALTER TABLE payments ADD COLUMN provider_payment_link_id VARCHAR(64) NULL AFTER provider_payment_id',
  ],
  [
    'provider_order_id',
    'ALTER TABLE payments ADD COLUMN provider_order_id VARCHAR(64) NULL AFTER provider_payment_link_id',
  ],
  [
    'provider_account_id',
    'ALTER TABLE payments ADD COLUMN provider_account_id VARCHAR(64) NULL AFTER provider_order_id',
  ],
  [
    'provider_mode',
    'ALTER TABLE payments ADD COLUMN provider_mode VARCHAR(16) NULL AFTER provider_account_id',
  ],
  [
    'is_test',
    'ALTER TABLE payments ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE AFTER provider_mode',
  ],
  [
    'verification_source',
    "ALTER TABLE payments ADD COLUMN verification_source VARCHAR(32) NOT NULL DEFAULT 'Manual' AFTER provider_mode",
  ],
  [
    'verified_at',
    'ALTER TABLE payments ADD COLUMN verified_at DATETIME NULL AFTER verification_source',
  ],
]

async function migrateExistingTables(dbName) {
  const [cols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payments'`,
    [dbName],
  )
  const existingCols = new Set(cols.map((c) => c.COLUMN_NAME))
  for (const [col, ddl] of PAYMENT_COLUMN_MIGRATIONS) {
    if (!existingCols.has(col)) await pool.query(ddl)
  }
  const [idxs] = await pool.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payments' AND INDEX_NAME = 'uq_payments_provider'`,
    [dbName],
  )
  if (!idxs.length) {
    await pool.query(
      'ALTER TABLE payments ADD UNIQUE KEY uq_payments_provider (provider_account_id,provider_mode,provider_payment_id)',
    )
  }
  const [appCols] = await pool.query(
    `SELECT COLUMN_NAME, COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'approvals'`,
    [dbName],
  )
  const appColMap = Object.fromEntries(appCols.map((c) => [c.COLUMN_NAME, c.COLUMN_TYPE]))
  if (!appColMap.payment_link_id) {
    await pool.query('ALTER TABLE approvals ADD COLUMN payment_link_id INT UNSIGNED NULL AFTER document_id')
  }
  if (appColMap.kind && !String(appColMap.kind).includes('PaymentLink')) {
    await pool.query(
      "ALTER TABLE approvals MODIFY COLUMN kind ENUM('Reminder','Document','Clarification','PaymentLink','Acknowledgement') NOT NULL",
    )
  }
  const [invCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'invoices'`,
    [dbName],
  )
  const existingInvCols = new Set(invCols.map((c) => c.COLUMN_NAME))
  if (!existingInvCols.has('is_test')) {
    await pool.query('ALTER TABLE invoices ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE AFTER notes')
    await pool.query(
      "UPDATE invoices i JOIN buyers b ON b.id=i.buyer_id SET i.is_test=1 WHERE b.name LIKE '%(Demo)%' OR i.number LIKE 'DP-LIVE-%'",
    )
  }
  const [linkCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment_links'`,
    [dbName],
  )
  const existingLinkCols = new Set(linkCols.map((c) => c.COLUMN_NAME))
  if (!existingLinkCols.has('is_test')) {
    await pool.query('ALTER TABLE payment_links ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE AFTER provider_mode')
    await pool.query("UPDATE payment_links SET is_test=1 WHERE provider_mode='test'")
  }
  if (!existingLinkCols.has('is_tranche')) {
    await pool.query('ALTER TABLE payment_links ADD COLUMN is_tranche BOOLEAN NOT NULL DEFAULT FALSE AFTER accept_partial')
  }
  const [psCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment_settings'`,
    [dbName],
  )
  const existingPsCols = new Set(psCols.map((c) => c.COLUMN_NAME))
  if (!existingPsCols.has('last_poll_attempt_at')) {
    await pool.query('ALTER TABLE payment_settings ADD COLUMN last_poll_attempt_at DATETIME NULL AFTER last_webhook_at')
  }
  if (!existingPsCols.has('next_poll_at')) {
    await pool.query('ALTER TABLE payment_settings ADD COLUMN next_poll_at DATETIME NULL AFTER last_poll_attempt_at')
  }
  if (!existingPsCols.has('polling_status')) {
    await pool.query("ALTER TABLE payment_settings ADD COLUMN polling_status VARCHAR(40) NOT NULL DEFAULT 'Idle' AFTER next_poll_at")
  }
  const [recCols] = await pool.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment_reconciliations'`,
    [dbName],
  )
  const existingRecCols = new Set(recCols.map((c) => c.COLUMN_NAME))
  if (!existingRecCols.has('ai_status')) {
    await pool.query("ALTER TABLE payment_reconciliations ADD COLUMN ai_status VARCHAR(24) NOT NULL DEFAULT 'None' AFTER details")
  }
  if (!existingRecCols.has('ai_attempts')) {
    await pool.query('ALTER TABLE payment_reconciliations ADD COLUMN ai_attempts INT UNSIGNED NOT NULL DEFAULT 0 AFTER ai_status')
  }
  if (!existingRecCols.has('ack_approval_id')) {
    await pool.query('ALTER TABLE payment_reconciliations ADD COLUMN ack_approval_id INT UNSIGNED NULL AFTER ai_attempts')
  }
  if (!existingRecCols.has('ai_error')) {
    await pool.query("ALTER TABLE payment_reconciliations ADD COLUMN ai_error VARCHAR(255) NOT NULL DEFAULT '' AFTER ack_approval_id")
  }
  const [recIdxs] = await pool.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'payment_reconciliations' AND INDEX_NAME = 'idx_reconcile_ai'`,
    [dbName],
  )
  if (!recIdxs.length) {
    await pool.query(
      'ALTER TABLE payment_reconciliations ADD INDEX idx_reconcile_ai (business_id,event_kind,ai_status,ack_approval_id)',
    )
  }
  const [taskCols] = await pool.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'followup_tasks' AND COLUMN_NAME = 'kind'`,
    [dbName],
  )
  if (taskCols[0] && !String(taskCols[0].COLUMN_TYPE).includes('Payment Review')) {
    await pool.query(
      "ALTER TABLE followup_tasks MODIFY COLUMN kind ENUM('Reminder','Commitment','Verification','Dispute','Clarification','Missed commitment','Payment Review') NOT NULL",
    )
  }
  await pool.query('INSERT IGNORE INTO payment_settings(business_id) SELECT id FROM businesses')
}

export async function initialize() {
  const info = await ensureDatabase()
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
  const statements = schema
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  const viewStatements = statements.filter((s) => /^CREATE\s+OR\s+REPLACE\s+VIEW\b/i.test(s))
  const tableStatements = statements.filter((s) => !/^CREATE\s+OR\s+REPLACE\s+VIEW\b/i.test(s))
  for (const statement of tableStatements) {
    await pool.query(statement)
  }
  await migrateExistingTables(info.database)
  for (const statement of viewStatements) {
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
