import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Save, ShieldCheck, RefreshCw, LogOut, CreditCard, Copy, HelpCircle, Bot, Zap, Pause, Play } from 'lucide-react'
import { PageHead, useData, Load, api, Field, Button, Notice, Badge, useApp, Modal } from './common'
export function Settings() {
  const { data: s, error, refresh } = useData('/settings', true),
    { setUser, notify } = useApp(),
    nav = useNavigate(),
    [test, setTest] = useState(null),
    [diagnostic, setDiagnostic] = useState(null),
    [payGuide, setPayGuide] = useState(false),
    [payBusy, setPayBusy] = useState(false),
    [aiBusy, setAiBusy] = useState(false),
    [err, setErr] = useState(''),
    [busy, wait] = useState(false)
  if (!s) return <Load error={error} refresh={refresh} />
  async function save(e) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    setErr('')
    try {
      await api('/settings', 'PATCH', {
        ...f,
        active: f.active === 'on',
        interval_days: Number(f.interval_days),
        max_reminders: Number(f.max_reminders),
      })
      setUser((await api('/auth/me')).user)
      await refresh()
      notify('Workspace preferences saved.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      wait(false)
    }
  }
  async function change(e) {
    e.preventDefault()
    const el = e.currentTarget,
      f = Object.fromEntries(new FormData(el))
    wait(true)
    setErr('')
    try {
      await api('/auth/change-password', 'POST', f)
      el.reset()
      notify('Password updated.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <PageHead eyebrow="Account" title="Workspace settings">
        Manage your business profile, mailbox and follow-up policy.
      </PageHead>
      <Notice bad>{err}</Notice>
      <form className="card" onSubmit={save}>
        <h2>Business & communication</h2>
        <div className="formgrid">
          <Field label="Business name" name="name" defaultValue={s.name} required maxLength={150} />
          <Field label="Workspace ID" value={s.business_id} readOnly />
          <Field
            label="Reminder interval (days)"
            name="interval_days"
            type="number"
            min="1"
            max="90"
            defaultValue={s.interval_days}
            required
          />
          <Field
            label="Maximum reminders"
            name="max_reminders"
            type="number"
            min="1"
            max="10"
            defaultValue={s.max_reminders}
            required
          />
          <Field label="Communication tone">
            <select name="tone" defaultValue={s.tone}>
              {['Professional', 'Friendly', 'Firm'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </Field>
          <Field label="Email language">
            <select name="language" defaultValue={s.language}>
              <option>English</option>
              <option>Hindi</option>
            </select>
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" name="active" defaultChecked={s.active} />
          Recovery assistant active
        </label>
        <button className="btn primary" disabled={busy}>
          <Save size={16} />
          Save settings
        </button>
      </form>
      <section className="card">
        <div className="split">
          <h2>Email connection</h2>
          <Badge>{s.transport}</Badge>
        </div>
        <p>
          {s.mailbox ||
            'Email is not connected to this workspace. A local administrator can bind a dedicated test mailbox to one live business using its workspace ID.'}
        </p>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={async () => setTest(await api('/settings/test-email', 'POST', {}))}
        >
          <ShieldCheck size={16} />
          Test SMTP and IMAP
        </Button>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={() => setDiagnostic({ address: s.mailbox, key: crypto.randomUUID() })}
        >
          Send test email
        </Button>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={async () => {
            const r = await api('/inbox/sync', 'POST', {})
            await refresh()
            notify(r.imported + ' replies imported.')
          }}
        >
          Sync inbox
        </Button>
        <p>
          Last inbox sync (UTC) · {s.sync?.last_success || 'No successful sync yet'}
          <br />
          Last invoice email submission (UTC) · {s.last_submission || 'None yet'}
        </p>
        <Notice bad>{s.sync?.error}</Notice>
        {diagnostic && (
          <Modal title="Confirm test email" onClose={() => setDiagnostic(null)}>
            <Field
              label="Authorized test recipient"
              type="email"
              value={diagnostic.address}
              onChange={(e) => setDiagnostic({ ...diagnostic, address: e.target.value })}
            />
            <Button
              onClick={async () => {
                try {
                  const r = await api('/settings/send-test', 'POST', {
                    ...diagnostic,
                    confirmed: true,
                  })
                  notify(r.summary)
                } finally {
                  setDiagnostic(null)
                }
              }}
            >
              Confirm and send test email
            </Button>
          </Modal>
        )}
        {test && (
          <Notice>
            SMTP · {test.SMTP} &nbsp; IMAP · {test.IMAP}
          </Notice>
        )}
      </section>
      <AutopilotSettingsCard s={s} busy={busy} wait={wait} setErr={setErr} refresh={refresh} notify={notify} />
      <AiEngineCard ai={s.aiEngine} busy={aiBusy} setBusy={setAiBusy} setErr={setErr} refresh={refresh} notify={notify} />
      <RazorpaySettingsCard
        p={s.payment}
        busy={payBusy}
        setBusy={setPayBusy}
        setErr={setErr}
        refresh={refresh}
        notify={notify}
        onOpenGuide={() => setPayGuide(true)}
      />
      {payGuide && <RazorpaySetupModal p={s.payment} onClose={() => setPayGuide(false)} />}
      {!s.demo && (
        <form className="card" onSubmit={change}>
          <h2>Change password</h2>
          <div className="formgrid">
            <Field
              label="Current password"
              name="current"
              type="password"
              autoComplete="current-password"
              required
            />
            <Field
              label="New password"
              name="password"
              type="password"
              minLength={10}
              maxLength={64}
              pattern="(?=.*[A-Za-z])(?=.*[0-9]).{10,}"
              autoComplete="new-password"
              required
            />
          </div>
          <button className="btn" disabled={busy}>
            Update password
          </button>
        </form>
      )}
      <div className="buttons">
        <Button
          onClick={async () => {
            await api('/auth/logout', 'POST', {})
            setUser(null)
            nav('/')
          }}
        >
          <LogOut size={15} />
          Log out
        </Button>
      </div>
    </>
  )
}

function AutopilotSettingsCard({ s, busy, wait, setErr, refresh, notify }) {
  const isAuto = s.recovery_mode === 'automatic'
  async function updateMode(patch, msg) {
    wait(true)
    setErr('')
    try {
      await api('/settings/autopilot', 'POST', patch)
      await refresh()
      notify(msg)
    } catch (ex) {
      setErr(ex.message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="card">
      <div className="split">
        <h2>
          <Zap size={18} /> Recovery Autopilot mode
        </h2>
        <div className="buttons">
          <Badge>{isAuto ? 'Automatic mode' : 'Manual approval'}</Badge>
          {s.autopilot_paused && <Badge>Autopilot paused</Badge>}
        </div>
      </div>
      <p>
        {isAuto
          ? 'Automatic mode authorizes routine reminders, original PDF resends, Razorpay link shares, and verified payment acknowledgements to send automatically via Gmail SMTP. Sensitive financial requests, disputes, and ambiguous messages stay in owner review. Switching to Automatic never sends pre-existing pending drafts.'
          : 'Manual mode holds every prepared email draft for owner review, editing, and approval before sending via Gmail SMTP.'}
      </p>
      <div className="autopilot-switch" role="group" aria-label="Workspace recovery mode">
        <button
          type="button"
          className={!isAuto ? 'active' : ''}
          disabled={busy}
          onClick={() =>
            updateMode(
              { recovery_mode: 'manual', autopilot_paused: false },
              'Switched workspace to Manual approval mode.',
            )
          }
        >
          Manual Approval
        </button>
        <button
          type="button"
          className={isAuto ? 'active' : ''}
          disabled={busy}
          onClick={() =>
            updateMode(
              { recovery_mode: 'automatic', autopilot_paused: false },
              'Enabled Automatic recovery mode for new eligible operations.',
            )
          }
        >
          Automatic Recovery
        </button>
        {isAuto && (
          <Button
            type="button"
            kind={s.autopilot_paused ? 'primary' : 'quiet danger'}
            disabled={busy}
            onClick={() =>
              updateMode(
                { autopilot_paused: !s.autopilot_paused },
                s.autopilot_paused
                  ? 'Autopilot resumed for Automatic mode.'
                  : 'Autopilot paused immediately; new sends require manual approval.',
              )
            }
          >
            {s.autopilot_paused ? <Play size={14} /> : <Pause size={14} />}
            {s.autopilot_paused ? 'Resume Autopilot' : 'Pause Autopilot'}
          </Button>
        )}
      </div>
    </section>
  )
}

function AiEngineCard({ ai, busy, setBusy, setErr, refresh, notify }) {
  if (!ai) return null
  async function runAiAction(path, okMsg) {
    setBusy(true)
    setErr('')
    try {
      const r = await api(path, 'POST', {})
      await refresh()
      if (r.ok === false && r.error) setErr(r.error)
      else notify(okMsg)
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card">
      <div className="split">
        <h2>
          <Bot size={18} /> AI Engine & optimization
        </h2>
        <div className="buttons">
          <Badge>{ai.activeModel}</Badge>
          <Badge>{ai.connectionStatus}</Badge>
        </div>
      </div>
      <div className="factgrid">
        <div>
          <small>Configured provider</small>
          {ai.provider}
        </div>
        <div>
          <small>Primary & fallback models</small>
          {ai.activeModel}
          {ai.fallbackModel ? ` · Fallback: ${ai.fallbackModel}` : ''}
        </div>
        <div>
          <small>Model availability</small>
          {ai.modelKnownAvailable === true
            ? 'Verified in project list'
            : ai.modelKnownAvailable === false
              ? 'Not listed for this API key'
              : ai.modelFormatValid
                ? 'Valid format · Click Refresh'
                : 'Invalid model ID format'}
        </div>
        <div>
          <small>AI requests today</small>
          {ai.requestsToday} ({ai.successfulRequests} ok · {ai.failedRequests} failed · {ai.rateLimitErrors} rate-limit)
        </div>
        <div>
          <small>Tokens recorded</small>
          {ai.inputTokens.toLocaleString('en-IN')} in · {ai.outputTokens.toLocaleString('en-IN')} out
        </div>
        <div>
          <small>AI calls avoided (deterministic)</small>
          {ai.deterministicOperations} operations
        </div>
        <div>
          <small>Pending AI jobs</small>
          {ai.pendingJobs} queued
        </div>
        <div>
          <small>Last successful AI request (UTC)</small>
          {ai.lastSuccessAt || 'None yet'}
        </div>
      </div>
      <Notice bad>{ai.lastError}</Notice>
      <div className="buttons">
        <Button
          type="button"
          disabled={busy || !ai.configured}
          onClick={() => runAiAction('/settings/ai/test', 'Gemini API connection verified.')}
        >
          <ShieldCheck size={15} /> Test AI Connection
        </Button>
        <Button
          type="button"
          disabled={busy || !ai.configured}
          onClick={() => runAiAction('/settings/ai/refresh-models', 'Refreshed available Gemini models.')}
        >
          <RefreshCw size={15} /> Refresh Model Availability
        </Button>
        <Button
          type="button"
          disabled={busy || !ai.configured}
          onClick={() => runAiAction('/settings/ai/retry-jobs', 'Retried pending AI queue.')}
        >
          <Play size={15} /> Retry Pending AI Jobs
        </Button>
      </div>
    </section>
  )
}

function RazorpaySettingsCard({ p, busy, setBusy, setErr, refresh, notify, onOpenGuide }) {
  if (!p) return null
  async function savePaymentPrefs(e) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget))
    setBusy(true)
    setErr('')
    try {
      await api('/settings/payments', 'PATCH', {
        allowPartialPayments: f.allowPartialPayments === 'on',
        linkExpiryDays: Number(f.linkExpiryDays),
        autoAttachPaymentLink: f.autoAttachPaymentLink === 'on',
        autoAcknowledgePayment: f.autoAcknowledgePayment === 'on',
      })
      await refresh()
      notify('Razorpay collection preferences saved.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }
  async function runPayAction(path, okMessage) {
    setBusy(true)
    setErr('')
    try {
      const r = await api(path, 'POST', {})
      await refresh()
      if (r.ok === false && r.error) setErr(r.error)
      else notify(okMessage)
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card">
      <div className="split">
        <h2>
          <CreditCard size={18} /> Online payment collection (Razorpay)
        </h2>
        <div className="buttons">
          {p.authorized && p.environmentLabel && (
            <Badge>{p.environmentLabel === 'Test' ? 'Test Mode' : 'Live Mode'}</Badge>
          )}
          <Badge>{p.status}</Badge>
        </div>
      </div>
      <p>{p.summary}</p>
      {p.authorized && p.pollingEnabled && p.pollingWorkerRunning && (
        <div className="poll-banner">
          Automatic payment verification is active through Razorpay API polling. Webhooks are not
          required for local development.
        </div>
      )}
      {p.authorized && (
        <>
          <div className="factgrid">
            <div>
              <small>Provider & environment</small>
              {p.provider || 'Razorpay'} · {p.environmentLabel || 'Live'}
            </div>
            <div>
              <small>Authorized workspace</small>
              {p.workspaceName} (ID {p.workspaceId})
            </div>
            <div>
              <small>API connectivity</small>
              {p.connected ? 'Verified' : p.status}
            </div>
            <div>
              <small>API Key ID</small>
              {p.keyHint || 'Not set in backend/.env'}
            </div>
            <div>
              <small>Verification method</small>
              {p.verificationMethod}
            </div>
            <div>
              <small>Polling worker & interval</small>
              {p.pollingEnabled
                ? `${p.pollingStatus || 'Active'} · Every ${p.pollingIntervalSeconds}s`
                : 'Disabled'}
            </div>
            <div>
              <small>Webhook configuration</small>
              {p.webhookStatus || (p.webhookConfigured ? 'Configured' : 'Not configured')}
            </div>
            <div>
              <small>Last verified (UTC)</small>
              {p.lastVerifiedAt || 'Not verified yet'}
            </div>
            <div>
              <small>Last reconciliation (UTC)</small>
              {p.lastReconciledAt || 'Pending first check'}
            </div>
            <div>
              <small>Next scheduled check (UTC)</small>
              {p.nextPollAt || 'Pending'}
            </div>
          </div>
          {p.webhookEnabled && p.webhookUrl && (
            <div className="copyline">
              <span>
                <small>Webhook URL</small>
                <code>{p.webhookUrl}</code>
              </span>
              <Button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(p.webhookUrl)
                  notify('Webhook URL copied.')
                }}
              >
                <Copy size={14} /> Copy URL
              </Button>
            </div>
          )}
          <Notice bad>{p.lastError}</Notice>
          <div className="buttons">
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                runPayAction(
                  '/settings/payments/test-connection',
                  'Razorpay API credentials verified.',
                )
              }
            >
              <ShieldCheck size={15} /> Test Connection
            </Button>
            <Button
              type="button"
              disabled={busy || !p.enabled}
              onClick={() =>
                runPayAction(
                  '/settings/payments/sync',
                  'Payment links and recent transactions synced.',
                )
              }
            >
              <RefreshCw size={15} /> Sync Payments Now
            </Button>
            <Button type="button" kind="quiet" onClick={onOpenGuide}>
              <HelpCircle size={15} /> Setup Instructions
            </Button>
          </div>
          <form onSubmit={savePaymentPrefs} className="prefs-form">
            <div className="formgrid">
              <Field
                label="Payment link expiry (days)"
                name="linkExpiryDays"
                type="number"
                min="1"
                max="90"
                defaultValue={p.linkExpiryDays}
                required
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                name="allowPartialPayments"
                defaultChecked={p.allowPartialPayments}
              />
              Allow partial payments on Razorpay links
            </label>
            <label className="check">
              <input
                type="checkbox"
                name="autoAttachPaymentLink"
                defaultChecked={p.autoAttachPaymentLink}
              />
              Automatically include Razorpay payment links in reminder drafts
            </label>
            <label className="check">
              <input
                type="checkbox"
                name="autoAcknowledgePayment"
                defaultChecked={p.autoAcknowledgePayment}
              />
              Prepare owner-approved acknowledgement email on verified payment
            </label>
            <button className="btn primary" disabled={busy}>
              <Save size={15} /> Save payment preferences
            </button>
          </form>
        </>
      )}
    </section>
  )
}

function RazorpaySetupModal({ p, onClose }) {
  return (
    <Modal title="Razorpay Setup Instructions" onClose={onClose}>
      <p>
        API secrets remain strictly in <code>backend/.env</code> on your server and are never stored
        in browser storage or database tables.
      </p>
      <ol className="guide-list">
        <li>
          Complete Razorpay merchant KYC and generate Live API Keys in Razorpay Dashboard under{' '}
          <strong>Account & Settings &rarr; API Keys</strong>.
        </li>
        <li>
          In <code>backend/.env</code>, set <code>RAZORPAY_ENABLED=true</code>,{' '}
          <code>RAZORPAY_MODE=live</code>, <code>RAZORPAY_KEY_ID</code>,{' '}
          <code>RAZORPAY_KEY_SECRET</code>, <code>RAZORPAY_WEBHOOK_SECRET</code>, and your public
          HTTPS URL as <code>PUBLIC_BASE_URL</code>.
        </li>
        <li>
          In Razorpay Dashboard &rarr; Webhooks, point the endpoint URL to{' '}
          <code>{p?.webhookUrl || 'https://your-domain/api/webhooks/razorpay'}</code> with the same{' '}
          <code>RAZORPAY_WEBHOOK_SECRET</code>.
        </li>
        <li>
          Subscribe to events: <code>payment_link.paid</code>,{' '}
          <code>payment_link.partially_paid</code>, <code>payment_link.cancelled</code>,{' '}
          <code>payment_link.expired</code>, <code>payment.captured</code>,{' '}
          <code>payment.failed</code>, <code>refund.processed</code>, and{' '}
          <code>payment.dispute.created</code>.
        </li>
        <li>
          Restart DuesPilot backend and click <strong>Test Connection</strong> here.
        </li>
      </ol>
    </Modal>
  )
}
