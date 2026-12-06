import { env, query, one, pool, requireThat } from '../db.js'
try {
  const id = Number(process.argv[2])
  requireThat(id > 0 && env.EMAIL_USER, 400, 'Set EMAIL_USER and supply the verified workspace ID.')
  const business = await one('SELECT * FROM businesses WHERE id=? AND demo=0', [id])
  requireThat(business, 404, 'Live workspace not found.')
  await query('UPDATE businesses SET mailbox=? WHERE id=?', [
    env.EMAIL_USER.toLowerCase().trim(),
    id,
  ])
  console.log('Mailbox bound to workspace', id)
} finally {
  await pool.end()
}
