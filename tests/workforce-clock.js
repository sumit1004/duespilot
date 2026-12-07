// Opt-in wall-clock check in its own database, including an actual scheduler process restart.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { env, tx, query, one, pool } from '../backend/db.js'
import { workspace } from './fixtures.js'
import { saveWorkers } from '../backend/workforce/service.js'
import { localMinute } from '../backend/workforce/domain.js'
import { notify } from '../backend/workforce/routes.js'
if (env.DB_NAME !== 'duespilot_workforce_clock_test')
  throw Error('Use DB_NAME=duespilot_workforce_clock_test.')
assert.equal(
  (await one('SELECT COUNT(*) n FROM workforce_settings')).n,
  0,
  'Use an empty dedicated clock-test schema.',
)
const childText =
  "import {startWorkforceJobs} from './backend/workforce/routes.js';import {pool} from './backend/db.js';const jobs=startWorkforceJobs();console.log('ready');process.stdin.once('data',async()=>{await jobs.stop();await pool.end();process.exit(0)})"
let owner, child
async function start() {
  child = spawn(process.execPath, ['--input-type=module', '-e', childText], {
    windowsHide: true,
    env: {
      ...process.env,
      LIVE_EMAIL_ENABLED: 'false',
      WORKFORCE_WA_TOKEN: '',
      GEMINI_API_KEY: '',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  await once(child.stdout, 'data')
}
async function stop() {
  if (child) {
    const finished = once(child, 'exit')
    child.stdin.end('stop')
    await finished
    child = null
  }
}
try {
  owner = await tx((db) =>
    workspace(db, {
      name: 'Clock QA',
      business: 'Clock QA',
      email: randomUUID() + '@example.invalid',
      hash: 'disabled',
    }),
  )
  await saveWorkers(owner.b, [{ name: 'Clock worker', mobile: '+12025550110', consent: true }])
  const w = await one('SELECT id FROM workforce_workers WHERE business_id=?', [owner.b])
  await query(
    "UPDATE workforce_settings SET autopilot=1,owner_notice=0,channel='manual' WHERE business_id=?",
    [owner.b],
  )
  const at = localMinute('Asia/Kolkata', new Date(Date.now() + 120000))
  await notify(owner.b, {
    key: randomUUID(),
    ids: [w.id],
    title: 'Two-minute clock check',
    template: 'general',
    body: '',
    channel: 'manual',
    at,
  })
  const state = () =>
    one(
      'SELECT COUNT(*) n,MIN(state) state FROM workforce_notification_recipients WHERE business_id=?',
      [owner.b],
    )
  await start()
  assert.equal((await state()).state, 'Scheduled')
  await stop()
  await start()
  console.log('Restarted scheduler; reminder persisted for', at, 'Asia/Kolkata.')
  const end = Date.now() + 150000
  let r
  do {
    await delay(2000)
    r = await state()
    assert.equal(r.n, 1)
  } while (r.state !== 'Manual send required' && Date.now() < end)
  assert.equal(r.state, 'Manual send required')
  await delay(11000)
  assert.deepEqual(await state(), r)
  console.log(
    'Clock PASS: automatic release, one recipient, no duplicate, manual handoff. No external submission.',
  )
} finally {
  await stop()
  if (owner) await query('DELETE FROM users WHERE id=?', [owner.user])
  await pool.end()
}
