import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import mysql from 'mysql2/promise'
import { pool, getDatabaseConfig, describeDatabaseError } from '../db.js'

const escapeId = (name) => '`' + String(name).replace(/`/g, '``') + '`'

export function classifyLegacyInvoiceEnvironment({ paymentModes = [], linkModes = [] } = {}) {
  const modes = [...paymentModes, ...linkModes]
    .map((mode) => String(mode || '').trim().toLowerCase())
    .filter((mode) => mode === 'test' || mode === 'live')
  const unique = new Set(modes)
  if (unique.size === 1 && unique.has('test')) return 'test'
  if (unique.size === 1 && unique.has('live')) return 'live'
  return 'review'
}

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
  await pool.query(`
    CREATE TABLE IF NOT EXISTS demo_sessions (
      token_hash CHAR(64) COLLATE utf8mb4_bin PRIMARY KEY,
      business_id INT UNSIGNED NOT NULL UNIQUE,
      csrf CHAR(64) COLLATE utf8mb4_bin NOT NULL,
      request_count INT UNSIGNED NOT NULL DEFAULT 0,
      expires_at DATETIME NOT NULL,
      last_seen_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_demo_sessions_expiry (expires_at),
      FOREIGN KEY (business_id) REFERENCES businesses(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `)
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
  const addedInvoiceIsTest = !existingInvCols.has('is_test')
  if (addedInvoiceIsTest) {
    await pool.query('ALTER TABLE invoices ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE AFTER notes')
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
  if (addedInvoiceIsTest) {
    const [invoiceMetadata] = await pool.query(
      `SELECT i.id,
              GROUP_CONCAT(DISTINCT CASE WHEN p.is_test=1 OR p.provider_mode='test' THEN 'test' WHEN p.provider_mode='live' THEN 'live' END) payment_modes,
              GROUP_CONCAT(DISTINCT CASE WHEN l.is_test=1 OR l.provider_mode='test' THEN 'test' WHEN l.provider_mode='live' THEN 'live' END) link_modes
       FROM invoices i
       LEFT JOIN payments p ON p.invoice_id=i.id
       LEFT JOIN payment_links l ON l.invoice_id=i.id
       GROUP BY i.id`,
    )
    let reviewCount = 0
    for (const row of invoiceMetadata) {
      const classification = classifyLegacyInvoiceEnvironment({
        paymentModes: String(row.payment_modes || '').split(',').filter(Boolean),
        linkModes: String(row.link_modes || '').split(',').filter(Boolean),
      })
      if (classification === 'test') {
        await pool.query('UPDATE invoices SET is_test=1 WHERE id=? AND is_test=0', [row.id])
      } else if (classification === 'review') {
        reviewCount += 1
      }
    }
    if (reviewCount) {
      console.warn(
        `Invoice environment migration left ${reviewCount} invoice(s) unchanged because verified provider metadata was missing or mixed. Owner review is required.`,
      )
    }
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
  if (!existingPsCols.has('default_invoice_environment')) {
    await pool.query("ALTER TABLE payment_settings ADD COLUMN default_invoice_environment VARCHAR(16) NOT NULL DEFAULT 'live' AFTER auto_acknowledge_payment")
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

  async function ensureColumns(tableName, defs) {
    const [tCols] = await pool.query(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [dbName, tableName],
    )
    const have = new Set(tCols.map((c) => c.COLUMN_NAME))
    for (const [col, ddl] of defs) {
      if (!have.has(col)) await pool.query(ddl)
    }
  }

  await ensureColumns('business_settings', [
    ['recovery_mode', "ALTER TABLE business_settings ADD COLUMN recovery_mode ENUM('manual','automatic') NOT NULL DEFAULT 'manual' AFTER language"],
    ['autopilot_paused', 'ALTER TABLE business_settings ADD COLUMN autopilot_paused TINYINT(1) NOT NULL DEFAULT 0 AFTER recovery_mode'],
    ['ai_provider', "ALTER TABLE business_settings ADD COLUMN ai_provider VARCHAR(32) NOT NULL DEFAULT 'gemini' AFTER autopilot_paused"],
    ['ai_primary_model', "ALTER TABLE business_settings ADD COLUMN ai_primary_model VARCHAR(80) NOT NULL DEFAULT 'gemini-3.5-flash-lite' AFTER ai_provider"],
    ['ai_fallback_model', "ALTER TABLE business_settings ADD COLUMN ai_fallback_model VARCHAR(80) NOT NULL DEFAULT 'gemini-3.6-flash' AFTER ai_primary_model"],
    ['ai_needs_attention', 'ALTER TABLE business_settings ADD COLUMN ai_needs_attention TINYINT(1) NOT NULL DEFAULT 0 AFTER ai_fallback_model'],
    ['ai_last_verified_at', 'ALTER TABLE business_settings ADD COLUMN ai_last_verified_at DATETIME NULL AFTER ai_needs_attention'],
    ['ai_last_success_at', 'ALTER TABLE business_settings ADD COLUMN ai_last_success_at DATETIME NULL AFTER ai_last_verified_at'],
    ['ai_last_error', "ALTER TABLE business_settings ADD COLUMN ai_last_error VARCHAR(300) NOT NULL DEFAULT '' AFTER ai_last_success_at"],
    ['ai_circuit_open_until', 'ALTER TABLE business_settings ADD COLUMN ai_circuit_open_until DATETIME NULL AFTER ai_last_error'],
    ['ai_consecutive_failures', 'ALTER TABLE business_settings ADD COLUMN ai_consecutive_failures INT UNSIGNED NOT NULL DEFAULT 0 AFTER ai_circuit_open_until'],
    ['ai_available_models', 'ALTER TABLE business_settings ADD COLUMN ai_available_models JSON NULL AFTER ai_consecutive_failures'],
  ])

  await ensureColumns('invoices', [
    ['recovery_mode_override', "ALTER TABLE invoices ADD COLUMN recovery_mode_override ENUM('inherit','manual','automatic') NOT NULL DEFAULT 'inherit' AFTER is_test"],
  ])

  await ensureColumns('buyers', [
    ['phone', 'ALTER TABLE buyers ADD COLUMN phone VARCHAR(24) NULL AFTER email'],
    ['whatsapp_consent', 'ALTER TABLE buyers ADD COLUMN whatsapp_consent TINYINT(1) NOT NULL DEFAULT 0 AFTER phone'],
    ['preferred_channel', "ALTER TABLE buyers ADD COLUMN preferred_channel ENUM('gmail','whatsapp','both') NOT NULL DEFAULT 'gmail' AFTER whatsapp_consent"],
  ])
  const [buyerPhoneIdx] = await pool.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'buyers' AND INDEX_NAME = 'idx_buyers_phone'`,
    [dbName],
  )
  if (!buyerPhoneIdx.length) {
    await pool.query('ALTER TABLE buyers ADD INDEX idx_buyers_phone (business_id,phone)')
  }

  await ensureColumns('emails', [
    ['normalized_body', 'ALTER TABLE emails ADD COLUMN normalized_body TEXT NULL AFTER analysis'],
    ['quoted_body', 'ALTER TABLE emails ADD COLUMN quoted_body MEDIUMTEXT NULL AFTER normalized_body'],
    ['headers_json', 'ALTER TABLE emails ADD COLUMN headers_json JSON NULL AFTER quoted_body'],
    ['processing_status', "ALTER TABLE emails ADD COLUMN processing_status ENUM('Received','Queued','Processing','Processed','Retry scheduled','Failed','Owner review required') NOT NULL DEFAULT 'Processed' AFTER headers_json"],
    ['processing_source', 'ALTER TABLE emails ADD COLUMN processing_source VARCHAR(32) NULL AFTER processing_status'],
    ['delivery_mode', 'ALTER TABLE emails ADD COLUMN delivery_mode VARCHAR(16) NULL AFTER processing_source'],
    ['approval_id', 'ALTER TABLE emails ADD COLUMN approval_id INT UNSIGNED NULL AFTER delivery_mode'],
    ['is_read', 'ALTER TABLE emails ADD COLUMN is_read TINYINT(1) NOT NULL DEFAULT 1 AFTER approval_id'],
    ['provider_status', 'ALTER TABLE emails ADD COLUMN provider_status VARCHAR(32) NULL AFTER is_read'],
    ['provider_detail', 'ALTER TABLE emails ADD COLUMN provider_detail VARCHAR(300) NULL AFTER provider_status'],
    ['external_chat_id', 'ALTER TABLE emails ADD COLUMN external_chat_id VARCHAR(64) NULL AFTER provider_detail'],
  ])
  const [emailTrCol] = await pool.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'emails' AND COLUMN_NAME = 'transport'`,
    [dbName],
  )
  if (emailTrCol[0] && !String(emailTrCol[0].COLUMN_TYPE).includes("'WhatsApp'")) {
    await pool.query("ALTER TABLE emails MODIFY COLUMN transport ENUM('Simulated','Gmail','WhatsApp') NOT NULL")
  }

  await ensureColumns('approvals', [
    ['channel', "ALTER TABLE approvals ADD COLUMN channel ENUM('gmail','whatsapp') NOT NULL DEFAULT 'gmail' AFTER transport"],
    ['recipient_phone', 'ALTER TABLE approvals ADD COLUMN recipient_phone VARCHAR(24) NULL AFTER channel'],
    ['provider_message_id', 'ALTER TABLE approvals ADD COLUMN provider_message_id VARCHAR(255) NULL AFTER recipient_phone'],
    ['provider_status', 'ALTER TABLE approvals ADD COLUMN provider_status VARCHAR(32) NULL AFTER provider_message_id'],
    ['delivery_mode', "ALTER TABLE approvals ADD COLUMN delivery_mode ENUM('Manual','Automatic') NOT NULL DEFAULT 'Manual' AFTER smtp_result"],
    ['processing_source', "ALTER TABLE approvals ADD COLUMN processing_source VARCHAR(32) NOT NULL DEFAULT 'AI' AFTER delivery_mode"],
    ['policy_decision', "ALTER TABLE approvals ADD COLUMN policy_decision VARCHAR(32) NOT NULL DEFAULT 'require_approval' AFTER processing_source"],
    ['policy_reason', "ALTER TABLE approvals ADD COLUMN policy_reason VARCHAR(300) NOT NULL DEFAULT '' AFTER policy_decision"],
    ['in_reply_to_email_id', 'ALTER TABLE approvals ADD COLUMN in_reply_to_email_id INT UNSIGNED NULL AFTER policy_reason'],
    ['ai_run_id', 'ALTER TABLE approvals ADD COLUMN ai_run_id INT UNSIGNED NULL AFTER in_reply_to_email_id'],
  ])
  const [appTrCol] = await pool.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'approvals' AND COLUMN_NAME = 'transport'`,
    [dbName],
  )
  if (appTrCol[0] && !String(appTrCol[0].COLUMN_TYPE).includes("'WhatsApp'")) {
    await pool.query("ALTER TABLE approvals MODIFY COLUMN transport ENUM('Simulated','Gmail','WhatsApp') NOT NULL")
  }

  await ensureColumns('agent_runs', [
    ['processing_source', "ALTER TABLE agent_runs ADD COLUMN processing_source VARCHAR(32) NOT NULL DEFAULT 'AI' AFTER email_id"],
    ['model', 'ALTER TABLE agent_runs ADD COLUMN model VARCHAR(80) NULL AFTER processing_source'],
    ['input_tokens', 'ALTER TABLE agent_runs ADD COLUMN input_tokens INT UNSIGNED NOT NULL DEFAULT 0 AFTER model'],
    ['output_tokens', 'ALTER TABLE agent_runs ADD COLUMN output_tokens INT UNSIGNED NOT NULL DEFAULT 0 AFTER input_tokens'],
    ['cached_tokens', 'ALTER TABLE agent_runs ADD COLUMN cached_tokens INT UNSIGNED NOT NULL DEFAULT 0 AFTER output_tokens'],
    ['http_status', 'ALTER TABLE agent_runs ADD COLUMN http_status SMALLINT UNSIGNED NULL AFTER cached_tokens'],
    ['error_code', 'ALTER TABLE agent_runs ADD COLUMN error_code VARCHAR(64) NULL AFTER http_status'],
  ])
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
  await migrateWorkforceTables(dbName)
}

export async function migrateWorkforceTables(dbName) {
  async function ensureWfColumns(tableName, defs) {
    const [tCols] = await pool.query(
      'SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [dbName, tableName],
    )
    const have = new Set(tCols.map((c) => c.COLUMN_NAME))
    for (const [col, ddl] of defs) {
      if (!have.has(col)) await pool.query(ddl)
    }
  }

  await ensureWfColumns('workforce_settings', [
    ['wa_web_enabled', 'ALTER TABLE workforce_settings ADD COLUMN wa_web_enabled BOOLEAN NOT NULL DEFAULT 0 AFTER timezone'],
    ['wa_web_status', "ALTER TABLE workforce_settings ADD COLUMN wa_web_status VARCHAR(32) NOT NULL DEFAULT 'disconnected' AFTER wa_web_enabled"],
    ['wa_web_name', 'ALTER TABLE workforce_settings ADD COLUMN wa_web_name VARCHAR(120) NULL AFTER wa_web_status'],
    ['wa_web_number', 'ALTER TABLE workforce_settings ADD COLUMN wa_web_number VARCHAR(32) NULL AFTER wa_web_name'],
    ['wa_web_error', "ALTER TABLE workforce_settings ADD COLUMN wa_web_error VARCHAR(300) NOT NULL DEFAULT '' AFTER wa_web_number"],
    ['wa_web_updated_at', 'ALTER TABLE workforce_settings ADD COLUMN wa_web_updated_at DATETIME NULL AFTER wa_web_error'],
    ['wa_connected', 'ALTER TABLE workforce_settings ADD COLUMN wa_connected BOOLEAN NOT NULL DEFAULT 0 AFTER wa_web_updated_at'],
    ['wa_disconnected', 'ALTER TABLE workforce_settings ADD COLUMN wa_disconnected BOOLEAN NOT NULL DEFAULT 0 AFTER wa_connected'],
    ['wa_business_account_id', 'ALTER TABLE workforce_settings ADD COLUMN wa_business_account_id VARCHAR(64) NULL AFTER wa_disconnected'],
    ['wa_phone_id', 'ALTER TABLE workforce_settings ADD COLUMN wa_phone_id VARCHAR(64) NULL AFTER wa_business_account_id'],
    ['wa_display_number', 'ALTER TABLE workforce_settings ADD COLUMN wa_display_number VARCHAR(32) NULL AFTER wa_phone_id'],
    ['wa_verified_name', 'ALTER TABLE workforce_settings ADD COLUMN wa_verified_name VARCHAR(120) NULL AFTER wa_display_number'],
    ['wa_version', "ALTER TABLE workforce_settings ADD COLUMN wa_version VARCHAR(16) NOT NULL DEFAULT 'v21.0' AFTER wa_verified_name"],
    ['wa_template_prefix', "ALTER TABLE workforce_settings ADD COLUMN wa_template_prefix VARCHAR(48) NOT NULL DEFAULT 'duespilot_' AFTER wa_version"],
    ['wa_token_enc', 'ALTER TABLE workforce_settings ADD COLUMN wa_token_enc TEXT NULL AFTER wa_template_prefix'],
    ['wa_verify_token', 'ALTER TABLE workforce_settings ADD COLUMN wa_verify_token VARCHAR(128) NULL AFTER wa_token_enc'],
    ['wa_app_secret_enc', 'ALTER TABLE workforce_settings ADD COLUMN wa_app_secret_enc TEXT NULL AFTER wa_verify_token'],
    ['wa_last_checked_at', 'ALTER TABLE workforce_settings ADD COLUMN wa_last_checked_at DATETIME NULL AFTER wa_app_secret_enc'],
    ['wa_last_error', "ALTER TABLE workforce_settings ADD COLUMN wa_last_error VARCHAR(300) NOT NULL DEFAULT '' AFTER wa_last_checked_at"],
  ])

  const [wsChanCol] = await pool.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'workforce_settings' AND COLUMN_NAME = 'channel'`,
    [dbName],
  )
  if (wsChanCol[0] && !String(wsChanCol[0].COLUMN_TYPE).includes("'whatsapp_web'")) {
    await pool.query(
      "ALTER TABLE workforce_settings MODIFY COLUMN channel ENUM('email','manual','cloud','whatsapp_web') NOT NULL DEFAULT 'whatsapp_web'",
    )
  }

  await ensureWfColumns('workforce_notifications', [
    ['attachment_id', 'ALTER TABLE workforce_notifications ADD COLUMN attachment_id INT UNSIGNED NULL AFTER rule_name'],
    ['created_at', 'ALTER TABLE workforce_notifications ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER run_at'],
  ])
  const [notifChanCol] = await pool.query(
    `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'workforce_notifications' AND COLUMN_NAME = 'channel'`,
    [dbName],
  )
  if (notifChanCol[0] && !String(notifChanCol[0].COLUMN_TYPE).includes("'whatsapp_web'")) {
    await pool.query(
      "ALTER TABLE workforce_notifications MODIFY COLUMN channel ENUM('email','manual','cloud','whatsapp_web') NOT NULL",
    )
  }

  await ensureWfColumns('ops_attendance', [
    ['origin', 'ALTER TABLE ops_attendance ADD COLUMN origin VARCHAR(255) NULL AFTER action'],
  ])

  await ensureWfColumns('workforce_notification_recipients', [
    ['submitted_at', 'ALTER TABLE workforce_notification_recipients ADD COLUMN submitted_at DATETIME NULL AFTER detail'],
    ['delivered_at', 'ALTER TABLE workforce_notification_recipients ADD COLUMN delivered_at DATETIME NULL AFTER submitted_at'],
    ['read_at', 'ALTER TABLE workforce_notification_recipients ADD COLUMN read_at DATETIME NULL AFTER delivered_at'],
  ])

  const [recStateCols] = await pool.query(
    `SELECT COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'workforce_notification_recipients' AND COLUMN_NAME IN ('state','detail')`,
    [dbName],
  )
  const stateCol = recStateCols.find((c) => String(c.COLUMN_TYPE).startsWith('enum'))
  if (
    stateCol &&
    (!String(stateCol.COLUMN_TYPE).includes("'Read'") ||
      !String(stateCol.COLUMN_TYPE).includes("'Paused'"))
  ) {
    await pool.query(
      "ALTER TABLE workforce_notification_recipients MODIFY COLUMN state ENUM('Scheduled','Queued','Processing','Submitted','Sent','Delivered','Read','Failed','Paused','Cancelled','Manual send required','Delivery uncertain') NOT NULL",
    )
  }
  const detailCol = recStateCols.find((c) => String(c.COLUMN_TYPE).startsWith('varchar'))
  if (detailCol && Number(detailCol.CHARACTER_MAXIMUM_LENGTH || 0) < 500) {
    await pool.query('ALTER TABLE workforce_notification_recipients MODIFY COLUMN detail VARCHAR(500)')
  }
}

export async function initialize() {
  const info = await ensureDatabase()
  const schema = (await readFile(new URL('../schema.sql', import.meta.url), 'utf8'))+'\n'+(await readFile(new URL('../workforce/schema.sql', import.meta.url), 'utf8'))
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
