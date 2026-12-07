import cron from 'node-cron'
import { env, query, one, tx, exclusive } from './db.js'
import { today, shiftDate, reminderBlock } from './domain.js'
import { invoice, settings, task } from './ledger.js'
import { analyzePending, syncInbox } from './mail.js'
import { runAgent } from './agent.js'
export async function processDue(b) {
  await exclusive('duespilot:jobs:' + b, async () => {
    const s = await settings(b)
    if (!s.active) return
    const due = await query(
      "SELECT * FROM followup_tasks WHERE business_id=? AND state='Pending' AND invoice_id IN (SELECT id FROM live_invoice_balances) AND due<=? AND kind IN ('Reminder','Commitment') ORDER BY kind='Commitment' DESC,due LIMIT 30",
      [b, today()],
    )
    for (const t of due) {
      const decision = await tx(async (db) => {
        const i = await invoice(b, t.invoice_id, db, true)
        const state = await one(
          'SELECT state FROM followup_tasks WHERE business_id=? AND id=? FOR UPDATE',
          [b, t.id],
          db,
        )
        if (state.state !== 'Pending') return
        if (i.archived || i.financial === 'Paid') {
          await query(
            "UPDATE followup_tasks SET state='Cancelled' WHERE business_id=? AND id=?",
            [b, t.id],
            db,
          )
          return
        }
        if (t.kind === 'Commitment') {
          const missed = await query(
            "UPDATE payment_commitments SET state='Missed' WHERE business_id=? AND invoice_id=? AND state='Promised' AND promised_on<?",
            [b, i.id, today()],
            db,
          )
          if (missed.affectedRows)
            await task(
              db,
              b,
              i.id,
              'Missed commitment',
              today(),
              'Promised date passed. Check receipt and review next steps.',
              'missed:' + t.id,
            )
          await query(
            "UPDATE followup_tasks SET state='Completed' WHERE business_id=? AND id=?",
            [b, t.id],
            db,
          )
          return
        }
        if (i.pending || reminderBlock(i, s) || !env.GEMINI_API_KEY) {
          await query(
            'UPDATE followup_tasks SET due=? WHERE business_id=? AND id=?',
            [shiftDate(today(), 1), b, t.id],
            db,
          )
          return
        }
        await query(
          'UPDATE followup_tasks SET due=? WHERE business_id=? AND id=?',
          [shiftDate(today(), 1), b, t.id],
          db,
        )
        return true
      })
      if (decision) await runAgent(b, t.invoice_id, 'Scheduled').catch(() => {})
    }
  })
}
export function startJobs() {
  let running = false
  let razorpayPollRunning = false
  let pollTimer = null
  let initialPollTimeout = null
  const seconds = Math.max(5, Math.min(59, Number(env.EMAIL_SYNC_INTERVAL_SECONDS) || 30))

  async function runRazorpayPollCycle() {
    if (razorpayPollRunning) return
    const {
      readRazorpayConfig,
      reconcilePendingPayments,
      processPendingPaymentAi,
      updatePollingWorkerState,
    } = await import('./razorpay.js')
    const rzpCfg = readRazorpayConfig()
    if (!rzpCfg.enabled || !rzpCfg.pollingEnabled) {
      updatePollingWorkerState({ running: false, activePoll: false, nextTickAt: null })
      return
    }
    razorpayPollRunning = true
    const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ')
    updatePollingWorkerState({ activePoll: true, lastTickAt: nowIso })
    try {
      const biz = await one(
        'SELECT id FROM businesses WHERE id=? AND demo=0',
        [rzpCfg.workspaceId],
      )
      if (biz) {
        await reconcilePendingPayments(biz.id)
        if (String(env.GEMINI_API_KEY || '').trim()) {
          await processPendingPaymentAi(biz.id).catch(() => {})
        }
      }
      const nextIso = new Date(Date.now() + rzpCfg.reconcileIntervalSeconds * 1000)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ')
      updatePollingWorkerState({
        activePoll: false,
        lastSuccessAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
        nextTickAt: nextIso,
        lastError: '',
      })
    } catch (err) {
      updatePollingWorkerState({
        activePoll: false,
        lastError: err?.message || 'Razorpay polling error',
      })
    } finally {
      razorpayPollRunning = false
    }
  }

  import('./razorpay.js')
    .then(({ readRazorpayConfig, updatePollingWorkerState }) => {
      const rzpCfg = readRazorpayConfig()
      if (rzpCfg.enabled && rzpCfg.pollingEnabled) {
        const intervalMs = Math.max(10, rzpCfg.reconcileIntervalSeconds) * 1000
        updatePollingWorkerState({
          running: true,
          startedAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
          nextTickAt: new Date(Date.now() + 1500).toISOString().slice(0, 19).replace('T', ' '),
        })
        initialPollTimeout = setTimeout(() => {
          void runRazorpayPollCycle()
        }, 1500)
        pollTimer = setInterval(() => {
          void runRazorpayPollCycle()
        }, intervalMs)
      }
    })
    .catch(() => {})

  const job = cron.schedule('*/' + seconds + ' * * * * *', async () => {
    if (running) return
    running = true
    try {
      await query(
        "UPDATE agent_runs SET state='Failed',summary='Interrupted run. Review the invoice and run analysis again.' WHERE state='Running' AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 20 MINUTE)",
      )
      await query(
        "UPDATE emails e JOIN agent_runs r ON r.email_id=e.id SET e.analysis='Review' WHERE e.analysis='Pending' AND r.state='Failed'",
      )
      await query(
        "INSERT IGNORE INTO followup_tasks(business_id,invoice_id,kind,due,detail,task_key) SELECT e.business_id,e.invoice_id,'Clarification',?, 'Interrupted reply analysis needs owner review.',CONCAT('analysis:',e.id) FROM emails e JOIN agent_runs r ON r.email_id=e.id WHERE e.analysis='Review' AND r.state='Failed' AND r.summary LIKE 'Interrupted run.%'",
        [today()],
      )
      await query('DELETE FROM upload_batches WHERE expires_at < UTC_TIMESTAMP()')
      await query(
        "DELETE FROM documents WHERE invoice_id IS NULL AND kind='Original' AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 HOUR) AND NOT EXISTS (SELECT 1 FROM upload_batch_files ubf WHERE ubf.document_id = documents.id)",
      )
      for (const b of await query('SELECT id,mailbox,demo FROM businesses WHERE demo=0')) {
        if (
          !b.demo &&
          b.mailbox &&
          env.LIVE_EMAIL_ENABLED === 'true' &&
          b.mailbox === env.EMAIL_USER?.toLowerCase()
        )
          await syncInbox(b.id).catch(() => {})
        await analyzePending(b.id)
        await processDue(b.id).catch(() => {})
      }
    } catch {
      console.error('Background check failed. Verify database connectivity.')
    } finally {
      running = false
    }
  })
  return {
    async stop() {
      if (initialPollTimeout) clearTimeout(initialPollTimeout)
      if (pollTimer) clearInterval(pollTimer)
      const { updatePollingWorkerState } = await import('./razorpay.js').catch(() => ({}))
      updatePollingWorkerState?.({ running: false, activePoll: false, nextTickAt: null })
      await job.stop()
      while (running || razorpayPollRunning) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    },
  }
}
