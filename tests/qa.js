import './offline.js'
import dotenv from 'dotenv'

// Only an explicit shell/CI selection can authorize a database test.
const file =
  dotenv.config({ path: new URL('../backend/.env', import.meta.url), processEnv: {}, quiet: true })
    .parsed || {}
const db = process.env.DB_NAME || ''
const host = (process.env.DB_HOST || file.DB_HOST || '127.0.0.1').trim().toLowerCase()
if (
  !/^[a-zA-Z0-9_]{1,59}_(qa|test)$/.test(db) ||
  db.toLowerCase() === (file.DB_NAME || 'duespilot').trim().toLowerCase() ||
  !['localhost', '127.0.0.1', '::1'].includes(host)
) {
  throw Error(
    'Select an explicit local DB_NAME ending in _qa or _test, different from backend/.env.',
  )
}
