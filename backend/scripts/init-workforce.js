import { readFile } from 'node:fs/promises'
import { pool, one, getDatabaseConfig } from '../db.js'
import { migrateWorkforceTables } from './init.js'
try {
  const ddl = await readFile(new URL('../workforce/schema.sql', import.meta.url), 'utf8')
  for (const statement of ddl.split(';').filter((s) => s.trim())) await pool.query(statement)
  await migrateWorkforceTables(getDatabaseConfig().database)
  const counts = await one(
    'SELECT (SELECT COUNT(*) FROM workforce_workers) workers,(SELECT COUNT(*) FROM workforce_salary_payments) salary_payments,(SELECT COUNT(*) FROM workforce_notification_recipients) deliveries',
  )
  console.log('Workforce schema ready.', counts)
} finally {
  await pool.end()
}
