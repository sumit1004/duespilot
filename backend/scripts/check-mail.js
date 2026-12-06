// Local administrator check. Authenticates without selecting a mailbox or submitting mail.
import { probeCredentials } from '../mail.js'
import { pool } from '../db.js'
try {
  const result = await probeCredentials()
  for (const [protocol, status] of Object.entries(result)) console.log(protocol, status)
  if (Object.values(result).some((v) => v !== 'Connected')) process.exitCode = 1
} finally {
  await pool.end()
}
