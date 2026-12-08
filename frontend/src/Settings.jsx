import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Save,
  ShieldCheck,
  RefreshCw,
  LogOut,
  CreditCard,
  Copy,
  HelpCircle,
  Bot,
  Zap,
  Pause,
  Play,
  MessageCircle,
  Users,
  Power,
  MapPin,
  Smartphone,
  FileBarChart2,
} from 'lucide-react'
import { PageHead, useData, Load, api, Field, Button, Notice, Badge, useApp, Modal, stamp } from './common'
import './workforce.css'

export function Settings({category}) {
  const { data: s, error, refresh } = useData('/settings', true),
    { data: wf, refresh: refreshWf } = useData(['general','integrations','automation'].includes(category)?'/workforce':null),
    { data: ops, refresh: refreshOps } = useData(['attendance','owner','reports'].includes(category)?'/operations':null),
    { setUser, notify } = useApp(),
    nav = useNavigate(),
    [test, setTest] = useState(null),
    [diagnostic, setDiagnostic] = useState(null),
    [payGuide, setPayGuide] = useState(false),
    [payBusy, setPayBusy] = useState(false),
    [aiBusy, setAiBusy] = useState(false),
    [wfBusy, setWfBusy] = useState(false),
    [opsBusy, setOpsBusy] = useState(false),
    [opsNotice, setOpsNotice] = useState(''),
    [err, setErr] = useState(''),
    [busy, wait] = useState(false)
  const dirty=React.useRef(new Set())
  useEffect(()=>{
   function change(e){if(e.target.form?.closest('.dp-settings'))dirty.current.add(e.target.form)}
   function leave(e){if(dirty.current.size){e.preventDefault();e.returnValue=''}}
   function navigate(e){if(dirty.current.size&&e.target.closest('a[href]')&&!confirm('Discard unsaved settings changes?')){e.preventDefault();e.stopPropagation()}}
   function submitted(e){dirty.current.delete(e.target)}
   document.addEventListener('change',change);document.addEventListener('submit',submitted,true);window.addEventListener('beforeunload',leave);document.addEventListener('click',navigate,true)
   return ()=>{document.removeEventListener('change',change);document.removeEventListener('submit',submitted,true);window.removeEventListener('beforeunload',leave);document.removeEventListener('click',navigate,true)}
  },[])
  if (!s) return <Load error={error} refresh={refresh} />

  async function refreshAll() {
    await Promise.all([refresh(), refreshWf(), refreshOps()])
  }
  async function save(e) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    setErr('')
    try {
      await api('/settings', 'PATCH', {
        name:f.name??s.name,tone:f.tone??s.tone,language:f.language??s.language,
        active:category==='automation'?f.active==='on':!!s.active,
        interval_days:Number(f.interval_days??s.interval_days),max_reminders:Number(f.max_reminders??s.max_reminders),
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
<div className="dp-settings"><PageHead title={{general:'General settings',integrations:'Integrations',automation:'Automation',attendance:'Attendance settings',owner:'Owner access',reports:'Report settings',account:'Account'}[category]}/>      <Notice bad>{err}</Notice>
      <Notice>{opsNotice}</Notice>
{category==='general'&&<>      <form id="general" className="card" onSubmit={save}>
        <h2>Business & communication</h2>
        <div className="formgrid">
          <Field label="Business name" name="name" defaultValue={s.name} required maxLength={150} />
          <Field label="Workspace ID" value={s.business_id} readOnly />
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
        <button className="btn primary" disabled={busy}>
          <Save size={16} />
          Save settings
        </button>
      </form>
{wf&&<form className="card" onSubmit={async e=>{e.preventDefault();try{await api('/workforce/settings','PATCH',{timezone:new FormData(e.currentTarget).get('timezone')});await refreshWf();notify('Timezone saved.')}catch(ex){setErr(ex.message)}}}><Field label="Workspace timezone" name="timezone" defaultValue={wf.settings.timezone} required/><button className="btn">Save timezone</button></form>}</>}
{category==='integrations'&&<>      <WhatsAppSettingsCard
        initialWa={wf?.whatsapp || s.whatsapp}
        refresh={refreshAll}
        notify={notify}
      />
      <section id="gmail" className="card">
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
      <div id="ai">
        <AiEngineCard ai={s.aiEngine} busy={aiBusy} setBusy={setAiBusy} setErr={setErr} refresh={refreshAll} notify={notify} />
      </div>
      <div id="razorpay">
        <RazorpaySettingsCard
          p={s.payment}
          busy={payBusy}
          setBusy={setPayBusy}
          setErr={setErr}
          refresh={refreshAll}
          notify={notify}
          onOpenGuide={() => setPayGuide(true)}
        />
      </div>
      {payGuide && <RazorpaySetupModal p={s.payment} onClose={() => setPayGuide(false)} />}
</>}
{category==='automation'&&<>      <div id="recovery">
        <AutopilotSettingsCard s={s} busy={busy} wait={wait} setErr={setErr} refresh={refreshAll} notify={notify} />
      </div>
<form className="card" onSubmit={save}><h2>Recovery schedule</h2><div className="formgrid">          <Field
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
</div>        <label className="check">
          <input type="checkbox" name="active" defaultChecked={s.active} />
          Recovery assistant active
        </label>
        <button className="btn primary" disabled={busy}>
          <Save size={16} />
          Save settings
        </button>
      </form>
      <WorkforceAutomationSettingsCard
        wf={wf}
        busy={wfBusy}
        setBusy={setWfBusy}
        setErr={setErr}
        refresh={refreshAll}
        notify={notify}
      />
</>}
{['attendance','owner','reports'].includes(category)&&      <OperationsSettingsCards category={category}
        ops={ops}
        busy={opsBusy}
        setBusy={setOpsBusy}
        setErr={setErr}
        setNotice={setOpsNotice}
        refresh={refreshAll}
        notify={notify}
      />
}{category==='account'&&<>      {!s.demo && (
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
</>}</div>    </>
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
      <details><summary>Advanced diagnostics</summary><div className="factgrid">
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
      </details><Notice bad>{ai.lastError}</Notice>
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
        defaultInvoiceEnvironment:
          f.defaultInvoiceEnvironment === 'test' && p.mode === 'test' ? 'test' : 'live',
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
      {p.authorized && p.mode === 'test' && (
        <Notice>
          <strong>Razorpay Test Mode is active</strong> — No real money will be deducted. Test Mode
          invoices can generate live Razorpay Test links; verified test payments stay strictly isolated
          from live business cash and revenue.
        </Notice>
      )}
      {p.authorized && p.modeMismatch && (
        <Notice bad>
          Configuration conflict: <code>RAZORPAY_MODE={p.mode}</code> does not match API Key ID prefix{' '}
          (<code>{p.keyMode || 'invalid'}</code>). Update <code>backend/.env</code> so mode and key prefix
          align cleanly.
        </Notice>
      )}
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
              <Field label="Default environment for new invoices & imports">
                <select
                  aria-label="Default environment for new invoices and imports"
                  name="defaultInvoiceEnvironment"
                  defaultValue={p.mode === 'test' && p.defaultInvoiceEnvironment === 'test' ? 'test' : 'live'}
                  key={p.defaultInvoiceEnvironment || 'live'}
                >
                  <option value="live">Live Business Invoice (default)</option>
                  <option value="test" disabled={p.mode !== 'test'}>
                    Test Mode Invoice (Razorpay Test Mode only)
                  </option>
                </select>
              </Field>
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

const ACTIVE_WA_POLL_STATES = [
  'initializing',
  'loading',
  'restoring',
  'waiting_qr',
  'reconnecting',
  'qr_ready',
  'authenticating',
]

function WhatsAppSettingsCard({ initialWa, refresh, notify }) {
  const [liveWa, setLiveWa] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [err, setErr] = useState('')
  const wa = liveWa || initialWa || {}
  const polling = ACTIVE_WA_POLL_STATES.includes(wa.status)

  useEffect(() => {
    if (!initialWa) return
    setLiveWa((prev) => {
      if (!prev) return initialWa
      if (
        ACTIVE_WA_POLL_STATES.includes(prev.status) &&
        ['disconnected', 'initializing'].includes(initialWa.status)
      ) {
        return prev
      }
      return initialWa
    })
  }, [initialWa])

  useEffect(() => {
    if (!polling) return
    let active = true
    const timer = setInterval(async () => {
      try {
        const st = await api('/workforce/whatsapp/status')
        if (!active) return
        setLiveWa(st)
        if (st.connected) {
          await refresh()
          notify('WhatsApp connected and ready across all modules.')
        }
      } catch {}
    }, 1000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [polling, refresh, notify])

  const statusLabel = wa.connected
    ? 'Connected'
    : wa.statusLabel ||
      (wa.status === 'qr_ready'
        ? 'Scan QR'
        : wa.status === 'waiting_qr'
          ? 'Waiting for QR'
          : wa.status === 'loading'
            ? 'Loading WhatsApp Web'
            : wa.status === 'restoring'
              ? 'Restoring session'
              : wa.status === 'reconnecting'
                ? 'Reconnecting'
                : wa.status === 'initializing'
                  ? 'Starting browser'
                  : wa.status === 'authenticating'
                    ? 'Authenticating'
                    : ['auth_failure', 'error'].includes(wa.status)
                      ? 'Connection failed'
                      : 'Disconnected')
  const statusClass = wa.connected
    ? 'ok'
    : ['auth_failure', 'error'].includes(wa.status)
      ? 'bad'
      : 'warn'

  async function handleConnect() {
    if (busy || polling) return
    setBusy(true)
    setErr('')
    setLiveWa((prev) => ({
      ...(prev || initialWa || {}),
      status: 'initializing',
      statusLabel: 'Starting browser',
      sessionState: 'Starting browser...',
      lastError: '',
    }))
    try {
      const res = await api('/workforce/whatsapp/connect', 'POST', {})
      if (res.whatsapp) setLiveWa(res.whatsapp)
      await refresh()
    } catch (e) {
      setLiveWa(null)
      setErr(e.message)
      notify(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  async function handleReset() {
    if (busy) return
    setBusy(true)
    setErr('')
    setLiveWa((prev) => ({
      ...(prev || initialWa || {}),
      status: 'initializing',
      statusLabel: 'Starting browser',
      sessionState: 'Clearing stale browser profile and starting fresh QR...',
      sessionNeedsReset: false,
      lastError: '',
    }))
    try {
      const res = await api('/workforce/whatsapp/reset', 'POST', {})
      if (res.whatsapp) setLiveWa(res.whatsapp)
      setConfirmReset(false)
      await refresh()
      notify('Cleared stale browser profile and started fresh QR initialization.')
    } catch (e) {
      setLiveWa(null)
      setErr(e.message)
      notify(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  async function handleDisconnect() {
    setBusy(true)
    setErr('')
    try {
      const res = await api('/workforce/whatsapp/disconnect', 'POST', {})
      if (res.whatsapp) setLiveWa(res.whatsapp)
      setConfirmDisconnect(false)
      await refresh()
      notify('WhatsApp disconnected cleanly.')
    } catch (e) {
      setErr(e.message)
      notify(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section id="whatsapp" className="card">
      <div className="wf-conn-head">
        <div className="wf-wa-head">
          <span className="wf-wa-icon">
            <MessageCircle size={18} />
          </span>
          <div>
            <h2>WhatsApp Connection</h2>
            <small>{wa.sessionState || statusLabel} · Shared single session</small>
          </div>
        </div>
        <span className={'wf-pill ' + statusClass}>{statusLabel}</span>
      </div>

      {wa.connected ? (
        <div className="wf-conn-meta">
          <div>
            <span>Connected account</span>
            {wa.accountName || 'Linked WhatsApp account'}
          </div>
          <div>
            <span>Phone number</span>
            {wa.phoneNumber || 'Connected'}
          </div>
          <div>
            <span>Session status</span>
            {wa.sessionState || 'Connected & Ready'}
          </div>
          <div>
            <span>Shared modules</span>
            Receivables, Workforce, Tasks, Attendance, Owner Commands & Reports
          </div>
        </div>
      ) : (
        <p style={{ marginTop: 10 }}>
          Connect one linked WhatsApp Web session to power buyer recovery, worker notifications, task updates, attendance confirmations, owner commands and reports.
        </p>
      )}

      {(err || wa.lastError) && <Notice bad>{err || wa.lastError}</Notice>}

      <div className="buttons">
        {!wa.connected ? (
          <>
            <Button kind="primary" disabled={busy || polling} onClick={handleConnect}>
              {wa.status === 'qr_ready'
                ? 'Scan QR code...'
                : wa.status === 'waiting_qr'
                  ? 'Waiting for QR...'
                  : wa.status === 'loading'
                    ? 'Loading WhatsApp Web...'
                    : wa.status === 'restoring'
                      ? 'Restoring session...'
                      : wa.status === 'reconnecting'
                        ? 'Reconnecting...'
                        : polling
                          ? 'Starting browser...'
                          : ['auth_failure', 'error'].includes(wa.status)
                            ? 'Reconnect WhatsApp'
                            : 'Connect WhatsApp'}
            </Button>
            {(['auth_failure', 'error'].includes(wa.status) || wa.sessionNeedsReset) && !polling && (
              <Button disabled={busy} onClick={() => setConfirmReset(true)}>
                Reset session &amp; scan new QR
              </Button>
            )}
          </>
        ) : (
          <Button kind="quiet danger" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
            Disconnect / Logout
          </Button>
        )}
        {polling && (
          <Button disabled={busy} onClick={handleDisconnect}>
            Cancel
          </Button>
        )}
      </div>

      {!wa.connected && wa.qrDataUrl && (
        <div className="wf-qr-wrap">
          <img className="wf-qr-img" src={wa.qrDataUrl} alt="WhatsApp authentication QR code" />
          <div>
            <ol className="wf-help-steps">
              <li>Open WhatsApp on your phone.</li>
              <li>Open Linked Devices &rarr; Link a Device.</li>
              <li>Scan this QR code.</li>
            </ol>
            {wa.qrExpiresInSeconds > 0 && (
              <small>QR refreshes automatically when expired ({wa.qrExpiresInSeconds}s).</small>
            )}
          </div>
        </div>
      )}

      {wa.unofficialNotice && (
        <p style={{ marginTop: 12 }}>
          <small>{wa.unofficialNotice}</small>
        </p>
      )}

      <details style={{ marginTop: 12 }}>
        <summary>Incoming listener & diagnostics</summary>
        <div className="factgrid" style={{ marginTop: 10 }}>
          <div>
            <small>Connection status</small>
            {statusLabel}
          </div>
          <div>
            <small>Incoming listener status</small>
            {wa.diagnostics?.listenerActive ? 'Active (Listening)' : wa.diagnostics?.listenerAttached ? 'Standby (Waiting for ready session)' : 'Inactive'}
          </div>
          <div>
            <small>Last incoming event</small>
            {wa.diagnostics?.lastIncomingAt ? `${stamp(wa.diagnostics.lastIncomingAt)}${wa.diagnostics.lastIncomingKind ? ` (${wa.diagnostics.lastIncomingKind})` : ''}` : 'None recorded yet'}
          </div>
          <div>
            <small>Last processed business message</small>
            {wa.diagnostics?.lastProcessedAt ? `${stamp(wa.diagnostics.lastProcessedAt)}${wa.diagnostics.lastProcessedModule ? ` · ${wa.diagnostics.lastProcessedModule}` : ''}` : 'None recorded yet'}
          </div>
          <div>
            <small>Incoming processing failures</small>
            {wa.diagnostics?.incomingFailures ?? 0}
          </div>
          <div>
            <small>Last sanitized error</small>
            {wa.diagnostics?.lastIncomingError || wa.lastError || 'None'}
          </div>
        </div>
      </details>

      {confirmDisconnect && (
        <Modal title="Disconnect WhatsApp session?" onClose={() => setConfirmDisconnect(false)}>
          <p>
            Disconnecting logs out the linked WhatsApp Web device and removes the saved local session. Buyer and worker WhatsApp sends will pause until reconnected.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmDisconnect(false)}>
              Cancel
            </button>
            <Button kind="danger" disabled={busy} onClick={handleDisconnect}>
              Confirm Disconnect
            </Button>
          </div>
        </Modal>
      )}

      {confirmReset && (
        <Modal title="Reset saved WhatsApp Web browser session?" onClose={() => setConfirmReset(false)}>
          <p>
            This removes only the local WhatsApp Web browser profile folder so a fresh QR code can be generated. Your DuesPilot invoices, workers, messages, and settings are untouched.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmReset(false)}>
              Cancel
            </button>
            <Button kind="danger" disabled={busy} onClick={handleReset}>
              Reset &amp; Generate QR
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}

function WorkforceAutomationSettingsCard({ wf, busy, setBusy, setErr, refresh, notify }) {
  if (!wf?.settings) return null
  const ws = wf.settings
  const rules = {
    autopilot: 'Workforce Autopilot (payroll & scheduled rules)',
    welcome: 'Welcome new workers automatically',
    meeting: 'Meeting reminders',
    deadline: 'Work deadline reminders',
    salary_notice: 'Salary updates and payment confirmations',
    owner_notice: 'Email owner about upcoming payroll',
  }
  async function patchWf(patch, msg) {
    setBusy(true)
    setErr('')
    try {
      await api('/workforce/settings', 'PATCH', patch)
      await refresh()
      notify(msg || 'Workforce automation updated.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section id="workforce" className="card">
      <div className="split">
        <h2>
          <Users size={18} /> Workforce automation
        </h2>
        <Button disabled={busy} onClick={() => patchWf({ paused: !ws.paused }, ws.paused ? 'Emergency pause released.' : 'Workforce emergency pause enabled.')}>
          <Power size={15} /> {ws.paused ? 'Release emergency pause' : 'Emergency pause'}
        </Button>
      </div>
      {Object.entries(rules).map(([k, label]) => (
        <div className="listrow" key={k}>
          <span>{label}</span>
          <Button disabled={busy} aria-pressed={!!ws[k]} onClick={() => patchWf({ [k]: !ws[k] })}>
            {ws[k] ? 'On' : 'Off'}
          </Button>
        </div>
      ))}
      <div className="formgrid" style={{ marginTop: 12 }}>
        <Field label="Default workforce channel">
          <select
            value={ws.channel === 'email' ? 'email' : 'whatsapp_web'}
            disabled={busy}
            onChange={(e) => patchWf({ channel: e.target.value })}
          >
            <option value="whatsapp_web">WhatsApp</option>
            <option value="email">Gmail</option>
          </select>
        </Field>
      </div>
    </section>
  )
}

function OperationsSettingsCards({ category,ops, busy, setBusy, setErr, setNotice, refresh, notify }) {
  if (!ops) return null
  const rt = ops.attendanceRuntime || {}
  const attReady = Boolean(rt.mobileReady ?? ops.attendanceMobileReady ?? ops.attendancePublicOriginConfigured)
  async function postOps(path, body, okMsg) {
    setBusy(true)
    setErr('')
    setNotice('')
    try {
      const r = await api('/operations' + path, 'POST', body)
      await refresh()
      const msg = r?.summary || okMsg || 'Updated.'
      setNotice(msg)
      notify(msg)
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {category==='attendance'&&<section id="attendance" className="card">
        <div className="split">
          <h2>
            <MapPin size={18} /> Attendance configuration
          </h2>
          <div className="buttons">
            <Badge>{attReady ? 'Mobile attendance ready' : 'Mobile link unavailable'}</Badge>
            <Badge>{ops.attendancePolicy?.enabled ? 'Policy enabled' : 'Policy disabled'}</Badge>
          </div>
        </div>
        <div className="factgrid" style={{ marginTop: 12 }}>
          <div>
            <small>Gateway status</small>
            {rt.gatewayStatus === 'online' ? 'Online (port 5080)' : 'Offline'}
          </div>
          <div>
            <small>Tunnel status</small>
            {rt.tunnelStatus === 'connected'
              ? 'Connected (Quick Tunnel)'
              : rt.tunnelStatus === 'not_required'
                ? 'Static HTTPS (No tunnel required)'
                : rt.tunnelStatus === 'reconnecting'
                  ? 'Reconnecting...'
                  : rt.tunnelStatus === 'disconnected'
                    ? 'Disconnected'
                    : 'Not configured'}
          </div>
          <div>
            <small>Current public HTTPS origin</small>
            {rt.publicOrigin || ops.attendancePublicOriginHint || 'Not configured'}
          </div>
          <div>
            <small>Last successful health check</small>
            {rt.lastHealthyAt ? stamp(rt.lastHealthyAt) : 'Not verified yet'}
          </div>
          <div>
            <small>Mobile attendance readiness</small>
            {attReady ? 'Ready (WhatsApp links active)' : 'Unavailable'}
          </div>
        </div>
        <div className="buttons" style={{ marginTop: 10, marginBottom: 10 }}>
          <Button
            type="button"
            disabled={busy}
            onClick={() =>
              postOps('/attendance-runtime/check', {}, 'Verified mobile attendance gateway & tunnel status.')
            }
          >
            <RefreshCw size={14} /> Check tunnel health
          </Button>
        </div>
        {!attReady ? (
          <Notice bad={Boolean(rt.lastError)}>
            {rt.lastError ||
              'ATTENDANCE_PUBLIC_ORIGIN is not set or the public tunnel is unreachable.'}{' '}
            Office settings and manual attendance exceptions work locally; for live mobile GPS links in
            development run <code>npm run dev:attendance</code>, or set a stable public HTTPS origin in
            production.
          </Notice>
        ) : (
          <Notice>
            Mobile GPS verification links are active via {rt.publicOrigin || ops.attendancePublicOriginHint}.
            {rt.mode === 'quick-tunnel'
              ? ' Quick Tunnel URLs are managed automatically by npm run dev:attendance.'
              : ''}
          </Notice>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            postOps(
              '/office',
              {
                office: f.get('office'),
                lat: Number(f.get('lat')),
                lng: Number(f.get('lng')),
                radius: Number(f.get('radius')),
                accuracy: Number(f.get('accuracy')),
              },
              'Office attendance location saved.',
            )
          }}
        >
          <div className="formgrid">
            <Field label="Office name" name="office" required defaultValue={ops.config?.office ?? ''} />
            <Button onClick={async e=>{
const f=e.currentTarget.form
if(!navigator.geolocation)throw Error('Location is unavailable in this browser.')
const pos=await new Promise((ok,no)=>navigator.geolocation.getCurrentPosition(ok,no,{enableHighAccuracy:true,timeout:20000}))
f.elements.lat.value=pos.coords.latitude
f.elements.lng.value=pos.coords.longitude
f.dispatchEvent(new Event('input',{bubbles:true}))
}}>Use my current location</Button>
<Field label="Latitude" name="lat" type="number" step="any" required defaultValue={ops.config?.lat ?? ''} />
            <Field label="Longitude" name="lng" type="number" step="any" required defaultValue={ops.config?.lng ?? ''} />
            <Field label="Allowed radius (m)" name="radius" type="number" min="10" max="5000" required defaultValue={ops.config?.radius ?? 100} />
            <Field label="Maximum uncertainty (m)" name="accuracy" type="number" min="1" max="200" required defaultValue={ops.config?.accuracy ?? 50} />
          </div>
          <Button type="submit" disabled={busy}>
            Save office location
          </Button>
        </form>
        <form
          style={{ marginTop: 14 }}
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            postOps(
              '/attendance-settings',
              {
                enabled: f.has('enabled'),
                checkin: f.get('checkin'),
                checkout: f.get('checkout'),
                retention: Number(f.get('retention')),
              },
              'Attendance policy saved.',
            )
          }}
        >
          <div className="formgrid">
            <Field label="Expected check-in" name="checkin" type="time" required defaultValue={String(ops.attendancePolicy?.checkin || '09:00').slice(0, 5)} />
            <Field label="Expected check-out" name="checkout" type="time" required defaultValue={String(ops.attendancePolicy?.checkout || '18:00').slice(0, 5)} />
            <Field label="Location retention (days)" name="retention" type="number" min="7" max="730" required defaultValue={ops.attendancePolicy?.retention_days ?? 90} />
          </div>
          <label className="check">
            <input type="checkbox" name="enabled" defaultChecked={!!ops.attendancePolicy?.enabled} />
            Attendance verification active
          </label>
          <Button type="submit" disabled={busy}>
            Save attendance policy
          </Button>
        </form>
      </section>}

      {category==='owner'&&<section id="owner-commands" className="card">
        <div className="split">
          <h2>
            <Smartphone size={18} /> Owner WhatsApp commands
          </h2>
          <Badge>{ops.config?.owner ? 'Verified' : ops.config?.ownerPhone ? 'Pending verification' : 'Not linked'}</Badge>
        </div>
        <p>
          {ops.config?.owner
            ? `Verified owner number: ${ops.config.owner}. Send COPILOT followed by any business instruction via WhatsApp.`
            : 'Link an authorized owner WhatsApp number (different from worker/buyer automation misuse) and confirm the verification challenge from that phone.'}
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            postOps('/owner', { phone: f.get('phone') })
          }}
        >
          <Field
            label="Authorized owner WhatsApp number"
            name="phone"
            placeholder="+919876543210"
            defaultValue={ops.config?.ownerPhone || ''}
            required
          />
          <div className="buttons">
            <Button type="submit" kind="primary" disabled={busy}>
              Generate verification challenge
            </Button>
            {ops.config?.ownerPhone && (
              <Button
                type="button"
                kind="quiet danger"
                disabled={busy}
                onClick={() => confirm('Revoke WhatsApp command access?') && postOps('/owner', { phone: '' }, 'Owner WhatsApp access revoked.')}
              >
                Revoke authorization
              </Button>
            )}
          </div>
        </form>
      </section>}

      {category==='reports'&&<section id="reports" className="card">
        <div className="split">
          <h2>
            <FileBarChart2 size={18} /> Daily business reports
          </h2>
          <Badge>{ops.config?.hour !== null && ops.config?.hour !== undefined ? `Scheduled at ${ops.config.hour}:00` : 'Manual only'}</Badge>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            const h = String(f.get('hour') || '').trim()
            postOps(
              '/schedule',
              {
                hour: h === '' ? null : Number(h),
                channel: f.get('channel'),
                alerts: f.has('alerts'),
              },
              'Daily business report preferences saved.',
            )
          }}
        >
          <div className="formgrid">
            <Field label="Delivery channel">
              <select name="channel" defaultValue={ops.config?.channel || 'email'}>
                <option value="email">Gmail</option>
                <option value="whatsapp_web">Verified WhatsApp</option>
              </select>
            </Field>
            <Field
              label="Daily report hour (0-23, workspace time; blank disables)"
              name="hour"
              type="number"
              min="0"
              max="23"
              defaultValue={ops.config?.hour ?? ''}
            />
          </div>
          <label className="check">
            <input type="checkbox" name="alerts" defaultChecked={!!ops.config?.alerts} />
            Send cash shortage and overdue task alerts automatically
          </label>
          <Button type="submit" kind="primary" disabled={busy}>
            Save report preferences
          </Button>
        </form>
      </section>}
    </>
  )
}

