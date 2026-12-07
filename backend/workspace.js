import { query, env } from './db.js'
export async function workspace(db, { name, business, email, hash, demo = false }) {
  const user = await query(
    'INSERT INTO users(name,email,password_hash) VALUES(?,?,?)',
    [name, email, hash],
    db,
  )
  const row = await query(
    'INSERT INTO businesses(user_id,name,demo) VALUES(?,?,?)',
    [user.insertId, business, demo],
    db,
  )
  await query(
    'INSERT INTO business_settings(business_id,interval_days,max_reminders) VALUES(?,?,?)',
    [
      row.insertId,
      Math.max(1, Math.min(90, Number(env.DEFAULT_FOLLOWUP_DAYS) || 3)),
      Math.max(1, Math.min(10, Number(env.MAX_FOLLOWUP_ATTEMPTS) || 3)),
    ],
    db,
  )
  await query('INSERT IGNORE INTO payment_settings(business_id) VALUES(?)', [row.insertId], db)
  return { user: user.insertId, b: row.insertId }
}
