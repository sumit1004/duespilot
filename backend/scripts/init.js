import { readFile } from 'node:fs/promises'
import { pool } from '../db.js'
export async function initialize() {
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8')
  for (const statement of schema
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean))
    await pool.query(statement)
}
try {
  await initialize()
  console.log('DuesPilot schema ready.')
} finally {
  await pool.end()
}
