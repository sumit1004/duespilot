import { fileURLToPath } from 'node:url'
import { describeDatabaseError, env, getDatabaseConfig, one, pool, query } from '../backend/db.js'
import { readRazorpayConfig } from '../backend/razorpay.js'

function normalized(value) {
  return String(value || '').trim().toLowerCase()
}

export function buildIntegrationDiagnostics({ dbRow, workspaces, envValues = env, razorpay }) {
  const configuredMailbox = normalized(envValues.EMAIL_USER)
  const gmailCredentialsConfigured = Boolean(
    normalized(envValues.EMAIL_USER) && normalized(envValues.EMAIL_APP_PASSWORD),
  )
  const liveEmailEnabled = normalized(envValues.LIVE_EMAIL_ENABLED) === 'true'
  const workspaceRows = (workspaces || []).map((row) => {
    const workspaceId = Number(row.id)
    return {
      id: workspaceId,
      name: String(row.name || ''),
      mailboxBound: Boolean(normalized(row.mailbox)),
      mailboxMatchesConfigured: Boolean(configuredMailbox && normalized(row.mailbox) === configuredMailbox),
      razorpayAuthorized: !row.demo && workspaceId === Number(razorpay?.workspaceId),
    }
  })

  return {
    database: { name: String(dbRow?.db_name || '') },
    runtime: { nodeEnv: String(envValues.NODE_ENV || 'development') },
    gmail: {
      credentialsConfigured: gmailCredentialsConfigured,
      enabled: liveEmailEnabled,
    },
    razorpay: {
      credentialsConfigured: Boolean(razorpay?.keyId && razorpay?.keySecret),
      enabled: Boolean(razorpay?.enabled),
      mode: String(razorpay?.mode || ''),
      authorizedWorkspaceId: Number(razorpay?.workspaceId || 0) || null,
    },
    workspaces: workspaceRows,
  }
}

export async function runDiagnostics() {
  const config = getDatabaseConfig()
  const dbRow = await one('SELECT DATABASE() AS db_name')
  const workspaces = await query(
    'SELECT id, name, demo, mailbox FROM businesses WHERE demo=0 ORDER BY id',
  )
  const result = buildIntegrationDiagnostics({
    dbRow,
    workspaces,
    envValues: env,
    razorpay: readRazorpayConfig(),
  })
  return {
    ...result,
    database: {
      ...result.database,
      host: config.host,
      port: config.port,
    },
  }
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invokedDirectly) {
  try {
    console.log(JSON.stringify(await runDiagnostics(), null, 2))
  } catch (error) {
    console.error(`[diagnose:integrations] ${describeDatabaseError(error)}`)
    process.exitCode = 1
  } finally {
    await pool.end().catch(() => {})
  }
}
