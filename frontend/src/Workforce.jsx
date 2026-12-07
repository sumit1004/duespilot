import React, { useEffect, useState } from 'react'
import { Upload, Send, Wallet, Plus, Power } from 'lucide-react'
import {
  api,
  useApp,
  useData,
  Load,
  PageHead,
  Button,
  Empty,
  Modal,
  Field,
  Notice,
} from './common'
import './workforce.css'
const path = '/workforce'
const fmt = (p) => {const n=BigInt(p);return '₹'+(n/100n).toLocaleString('en-IN')+(n%100n?'.'+String(n%100n).padStart(2,'0'):'')}
const labels = {
  workers: 'Workers',
  notifications: 'Notifications',
  payments: 'Payments',
  automation: 'Automation',
}
const names = {
  welcome: 'Welcome message',
  meeting: 'Meeting reminder',
  holiday: 'Holiday announcement',
  deadline: 'Work reminder',
  salary: 'Salary update',
  confirmation: 'Salary payment confirmation',
  general: 'General announcement',
}
const channels = {
  email: 'Gmail',
  manual: 'WhatsApp click-to-chat',
  cloud: 'WhatsApp Business Platform',
}
const rules = {
  autopilot: 'Workforce Autopilot',
  welcome: 'Welcome new workers',
  meeting: 'Meeting reminders',
  deadline: 'Work deadline reminders',
  salary_notice: 'Salary updates and payment confirmations',
  owner_notice: 'Email owner about upcoming payroll',
}
const initial = {
  code: '',
  name: '',
  mobile: '',
  email: '',
  department: '',
  designation: '',
  joined: '',
  salary: '0',
  pay_day: '1',
  language: 'English',
  consent: false,
  active: true,
}
function Picker({ k, value, update, label }) {
  if (['language', 'consent', 'active'].includes(k)) {
    const options =
      k === 'language'
        ? ['English', 'Hindi']
        : k === 'active'
          ? ['Active', 'Inactive']
          : ['Yes', 'No']
    const val =
      k === 'language'
        ? value
        : value === true || value === 1 || /^(true|yes|active|1)$/i.test(value)
          ? options[0]
          : options[1]
    return (
      <select
        aria-label={label}
        value={val}
        onChange={(e) => update(k === 'language' ? e.target.value : e.target.value === options[0])}
      >
        {options.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    )
  }
  return (
    <input
      aria-label={label}
      type={
        k === 'joined'
          ? 'date'
          : k === 'email'
            ? 'email'
            : ['salary', 'pay_day'].includes(k)
              ? 'number'
              : 'text'
      }
      min={k === 'pay_day' ? 1 : k === 'salary' ? 0 : undefined}
      max={k === 'pay_day' ? 31 : undefined}
      step={k === 'salary' ? '.01' : undefined}
      required={k === 'name'}
      value={value ?? ''}
      onChange={(e) => update(e.target.value)}
    />
  )
}
function WorkerEditor({ d, row, close, save }) {
  const [w, set] = useState({ ...initial, ...row }),
    [err, error] = useState(''),
    [busy, wait] = useState(false)
  return (
    <Modal title={row ? 'Edit worker' : 'Add worker'} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          wait(true)
          try {
            await save(row ? '/workers/' + row.id : '/workers', row ? 'PATCH' : 'POST', w)
            close()
          } catch (e) {
            error(e.message)
          } finally {
            wait(false)
          }
        }}
      >
        <div className="formgrid">
          {Object.entries(d.headers).map(([k, label]) => (
            <Field key={k} label={label + (k === 'code' ? ' (optional)' : '')}>
              <Picker k={k} value={w[k]} label={label} update={(v) => set({ ...w, [k]: v })} />
            </Field>
          ))}
        </div>
        <Notice bad>{err}</Notice>
        <button className="btn primary" disabled={busy}>
          Save worker
        </button>
      </form>
    </Modal>
  )
}
function Importer({ d, close, save }) {
  const [rows, set] = useState([]),
    [error, err] = useState(''),
    [busy, wait] = useState(false)
  async function upload(f) {
    if (!f) return
    const fd = new FormData()
    fd.append('file', f)
    wait(true)
    try {
      const r = await api('/workforce/preview', 'POST', fd)
      set(r.rows.map((v) => ({ ...v, row: { ...initial, ...v.row } })))
      err('')
    } catch (e) {
      err(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Import workers" onClose={close}>
      <a href="/api/workforce/template" download>
        Download Excel template
      </a>
      <div
        className="uploadbox"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          upload(e.dataTransfer.files[0])
        }}
      >
        <Field label="Drop an Excel or CSV file here, or choose a file">
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            disabled={busy}
            onChange={(e) => upload(e.target.files[0])}
          />
        </Field>
      </div>
      {rows.length > 0 && (
        <>
          <p>{rows.length} workers in preview</p>
          <div className="scrolltable wf-preview">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  {Object.values(d.headers).map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                  <th>Validation</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((v, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    {Object.entries(d.headers).map(([k, h]) => (
                      <td key={k}>
                        <Picker
                          k={k}
                          label={h + ' row ' + (i + 1)}
                          value={v.row[k]}
                          update={(x) =>
                            set(
                              rows.map((r, j) =>
                                j === i ? { row: { ...r.row, [k]: x }, error: 'Edited' } : r,
                              ),
                            )
                          }
                        />
                      </td>
                    ))}
                    <td>{v.error || 'Ready'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <Notice bad>{error}</Notice>
      <Button
        kind="primary"
        disabled={busy || !rows.length}
        onClick={async () => {
          try {
            const values = rows.map((v) => v.row),
              r = await api(path + '/validate', 'POST', { rows: values })
            if (r.rows.some((x) => x.error)) {
              set(r.rows)
              err('Correct the marked rows before importing.')
              return
            }
            await save('/import', 'POST', { rows: values })
            close()
          } catch (e) {
            err(e.message)
          }
        }}
      >
        Import all {rows.length || ''}
      </Button>
    </Modal>
  )
}
function stateTone(state) {
  if (['Delivered', 'Read'].includes(state)) return 'ok'
  if (['Submitted', 'Sent'].includes(state)) return 'info'
  if (['Failed'].includes(state)) return 'bad'
  if (['Delivery uncertain', 'Manual send required', 'Scheduled', 'Queued', 'Processing'].includes(state))
    return 'warn'
  return ''
}

function Composer({ d, save, close, scheduled = false, onOpenConnections }) {
  const [v, set] = useState({
      title: '',
      template: 'general',
      body: '',
      channel: d.providers[d.settings.channel]
        ? d.settings.channel
        : d.settings.channel === 'cloud'
          ? 'cloud'
          : 'manual',
      ids: [],
      at: '',
      frequency: 'once',
      key: crypto.randomUUID(),
    }),
    [scope, filter] = useState('selected'),
    [later, schedule] = useState(scheduled),
    [err, error] = useState(''),
    [busy, wait] = useState(false)
  const put = (k, x) => set({ ...v, [k]: x }),
    departments = [...new Set(d.workers.map((w) => w.department).filter(Boolean))],
    eligible = d.workers.filter(
      (w) => w.active && w.consent && (v.channel === 'email' ? w.email : w.mobile),
    ),
    ids =
      scope === 'selected'
        ? v.ids.filter((id) => eligible.some((w) => w.id === id))
        : eligible
            .filter((w) => scope === 'all' || w.department === scope.slice(4))
            .map((w) => w.id),
    providerReady = !!d.providers[v.channel],
    waInfo = d.providers.whatsapp || {}
  return (
    <Modal title={later ? 'Schedule notification' : 'Send notification'} onClose={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          wait(true)
          try {
            await save('/notifications', 'POST', { ...v, ids, at: later ? v.at : '' })
            close()
          } catch (e) {
            error(e.message)
          } finally {
            wait(false)
          }
        }}
      >
        <div className="formgrid">
          <Field label="Channel">
            <select
              aria-label="Channel"
              value={v.channel}
              onChange={(e) =>
                set({
                  ...v,
                  channel: e.target.value,
                  body: e.target.value === 'cloud' ? '' : v.body,
                })
              }
            >
              {Object.entries(channels).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                  {!d.providers[k] ? ' (Not connected)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Recipients">
            <select aria-label="Recipients" value={scope} onChange={(e) => filter(e.target.value)}>
              <option value="selected">Select workers</option>
              <option value="all">All active, consenting workers</option>
              {departments.map((n) => (
                <option key={n} value={'dep:' + n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {!providerReady && (
          <Notice bad>
            {v.channel === 'cloud'
              ? waInfo.lastError ||
                (waInfo.disconnected
                  ? 'WhatsApp Business Platform is disconnected. Reconnect it in Notifications, or explicitly switch to WhatsApp click-to-chat / Gmail.'
                  : 'WhatsApp Business Platform is not connected. Add your Meta Cloud API Phone Number ID and Access Token under Notifications → Messaging Connections, or explicitly select another channel.')
              : 'Gmail is not connected to this workspace. Connect Gmail in Account → Settings or select another channel.'}{' '}
            {onOpenConnections && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  close()
                  onOpenConnections()
                }}
              >
                Open connections
              </button>
            )}
          </Notice>
        )}
        {v.channel === 'manual' && (
          <Notice>
            WhatsApp click-to-chat does not send automatically. It queues Open chat links so you can
            send from Linked Devices on WhatsApp Web or WhatsApp App.
          </Notice>
        )}
        {scope === 'selected' && (
          <div className="wf-choices">
            {eligible.map((w) => (
              <label key={w.id}>
                <input
                  type="checkbox"
                  checked={v.ids.includes(w.id)}
                  onChange={(e) =>
                    put(
                      'ids',
                      e.target.checked ? [...v.ids, w.id] : v.ids.filter((id) => id !== w.id),
                    )
                  }
                />
                {w.name} · {w.code} ({v.channel === 'email' ? w.email : w.mobile})
              </label>
            ))}
            {!eligible.length && (
              <small>No active, consenting workers have a {v.channel === 'email' ? 'valid email' : 'mobile number'}.</small>
            )}
          </div>
        )}
        <p>{ids.length} eligible recipients</p>
        <Field
          label="Subject or reminder title"
          required
          maxLength={160}
          value={v.title}
          onChange={(e) => put('title', e.target.value)}
        />
        <Field label="Template">
          <select value={v.template} onChange={(e) => put('template', e.target.value)}>
            {Object.entries(names).map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <p>
          {d.templates[v.template][0]}
          <br />
          {d.templates[v.template][1]}
        </p>
        {v.channel !== 'cloud' && (
          <Field label="Custom message (optional)">
            <textarea
              value={v.body}
              onChange={(e) => put('body', e.target.value)}
              placeholder="Use {name}, {department} or {company}"
            />
          </Field>
        )}
        <label className="check">
          <input type="checkbox" checked={later} onChange={(e) => schedule(e.target.checked)} />
          Schedule for later
        </label>
        {later && (
          <div className="formgrid">
            <Field
              label={'Date and time · ' + d.settings.timezone}
              type="datetime-local"
              required
              value={v.at}
              onChange={(e) => put('at', e.target.value)}
            />
            <Field label="Repeat">
              <select value={v.frequency} onChange={(e) => put('frequency', e.target.value)}>
                {['once', 'daily', 'weekly', 'monthly'].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </Field>
          </div>
        )}
        {later && !d.settings.autopilot && (
          <Notice>Scheduled messages wait until Workforce Autopilot is on.</Notice>
        )}
        <Notice bad>{err}</Notice>
        <button
          className="btn primary"
          disabled={busy || !ids.length || !providerReady || !!d.settings.paused}
        >
          {later ? 'Schedule' : v.channel === 'manual' ? 'Prepare chats' : 'Send notification'} to{' '}
          {ids.length}
        </button>
      </form>
    </Modal>
  )
}
function Payment({ row, close, save, d }) {
  const [err, error] = useState(''),
    [busy, wait] = useState(false)
  return (
    <Modal title="Record verified salary payment" onClose={close}>
      <p>
        {row.name} · {row.period} · Pending {fmt(BigInt(row.amount) - BigInt(row.paid))}
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          wait(true)
          const v = Object.fromEntries(new FormData(e.currentTarget))
          try {
            await save('/payroll/' + row.id + '/payment', 'POST', {
              ...v,
              notify: v.notify === 'on',
              verified: true,
            })
            close()
          } catch (e) {
            error(e.message)
          } finally {
            wait(false)
          }
        }}
      >
        <Field
          label="Verified amount (₹)"
          name="amount"
          type="number"
          min=".01"
          step=".01"
          required
        />
        <Field label="Bank or payment receipt reference" name="reference" minLength={3} required />
        <Field label="Payment date" name="date" type="date" required />
        <label className="check">
          <input type="checkbox" required />I verified this outgoing payment against its bank or
          payment receipt.
        </label>
        <label className="check">
          <input
            type="checkbox"
            name="notify"
            defaultChecked={!!(d.settings.autopilot && d.settings.salary_notice)}
          />
          Send this worker a confirmation
        </label>
        <Notice bad>{err}</Notice>
        <button className="btn primary" disabled={busy}>
          Record payment
        </button>
      </form>
    </Modal>
  )
}
function WhatsAppConnectionCard({ d, refresh, notify }) {
  const wa = d.providers.whatsapp || {}
  const [showSetup, setShowSetup] = useState(false)
  const [showTest, setShowTest] = useState(false)
  const [busy, setBusy] = useState(false)
  const [formErr, setFormErr] = useState('')
  const [testResult, setTestResult] = useState(null)
  const [cfg, setCfg] = useState({
    phone_id: wa.phoneId || '',
    business_account_id: wa.businessAccountId || '',
    token: '',
    version: wa.apiVersion || 'v21.0',
    template_prefix: wa.templatePrefix || 'duespilot_',
    verify_token: '',
    app_secret: '',
  })
  const eligibleWorkers = d.workers.filter((w) => w.active && w.consent && w.mobile)
  const [testForm, setTestForm] = useState({
    worker_id: eligibleWorkers[0]?.id ? String(eligibleWorkers[0].id) : '',
    mobile: '',
    template_name: 'hello_world',
    language_code: 'en_US',
  })

  const statusLabel = wa.cloudConnected
    ? 'Connected'
    : wa.disconnected
      ? 'Disconnected'
      : wa.lastError
        ? 'Configuration error'
        : 'Not connected'
  const statusClass = wa.cloudConnected ? 'ok' : wa.lastError ? 'bad' : 'warn'
  const webhookUrl =
    (typeof window !== 'undefined' ? window.location.origin : '') +
    (wa.webhookPath || '/api/webhooks/workforce-whatsapp')

  async function runAction(fn, msg) {
    setBusy(true)
    setFormErr('')
    try {
      const res = await fn()
      await refresh()
      if (msg) notify(msg)
      return res
    } catch (e) {
      setFormErr(e.message)
      notify(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wf-conn-grid">
      <div className="wf-conn-card">
        <div className="wf-conn-head">
          <div>
            <strong>Gmail</strong>
            <div>
              <small>{d.providers.email ? d.providers.mailbox : 'Not connected to this workspace'}</small>
            </div>
          </div>
          <span className={'wf-pill ' + (d.providers.email ? 'ok' : 'warn')}>
            {d.providers.email ? 'Connected' : 'Not connected'}
          </span>
        </div>
        {d.providers.email && (
          <div className="buttons" style={{ marginTop: 10 }}>
            <Button
              disabled={busy}
              onClick={async () => {
                const r = await api('/settings/test-email', 'POST', {})
                notify(
                  'SMTP: ' + r.SMTP + ' · IMAP: ' + r.IMAP,
                  r.SMTP !== 'Connected' || r.IMAP !== 'Connected',
                )
              }}
            >
              Check Gmail connection
            </Button>
          </div>
        )}
      </div>

      <div className="wf-conn-card">
        <div className="wf-conn-head">
          <div>
            <strong>WhatsApp Business Platform (Official Meta Cloud API)</strong>
            <div>
              <small>Used for unattended automatic sending & scheduled reminders</small>
            </div>
          </div>
          <span className={'wf-pill ' + statusClass}>{statusLabel}</span>
        </div>

        <div className="wf-conn-meta">
          <div>
            <span>Provider type</span>
            {wa.cloudConnected
              ? 'Official Meta Cloud API (' + (wa.source === 'environment' ? 'Server env' : 'Workspace') + ')'
              : 'Official Meta Cloud API (Disconnected)'}
          </div>
          <div>
            <span>Connected business number</span>
            {wa.displayNumber || (wa.cloudConnected ? 'Phone ID ' + wa.phoneId : 'Not verified')}
            {wa.verifiedName ? ' · ' + wa.verifiedName : ''}
          </div>
          <div>
            <span>Automatic sending</span>
            {wa.automaticAvailable ? 'Available (approved templates)' : 'Unavailable'}
          </div>
          <div>
            <span>Credentials</span>
            {wa.phoneId ? `Phone ID ${wa.phoneId} · Token ${wa.tokenHint || 'saved'}` : 'None configured'}
          </div>
        </div>

        {wa.lastError && <Notice bad>Provider error: {wa.lastError}</Notice>}

        <div className="buttons">
          <Button
            onClick={() => {
              setCfg({
                phone_id: wa.phoneId || '',
                business_account_id: wa.businessAccountId || '',
                token: '',
                version: wa.apiVersion || 'v21.0',
                template_prefix: wa.templatePrefix || 'duespilot_',
                verify_token: '',
                app_secret: '',
              })
              setShowSetup((v) => !v)
            }}
          >
            {wa.cloudConnected ? 'Update connection' : 'Connect WhatsApp API'}
          </Button>
          {wa.cloudConfigured && (
            <Button
              disabled={busy}
              onClick={() =>
                runAction(
                  () => api('/workforce/whatsapp/reconnect', 'POST', {}),
                  'Verified WhatsApp Cloud API connection.',
                )
              }
            >
              Reconnect / Verify
            </Button>
          )}
          {wa.cloudConnected && (
            <>
              <Button disabled={busy} onClick={() => setShowTest((v) => !v)}>
                Send test message
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  runAction(
                    () => api('/workforce/whatsapp/disconnect', 'POST', { clearCredentials: false }),
                    'Disconnected automatic WhatsApp sending.',
                  )
                }
              >
                Disconnect
              </Button>
            </>
          )}
        </div>

        {showSetup && (
          <form
            className="wf-setup-box"
            onSubmit={async (e) => {
              e.preventDefault()
              const res = await runAction(
                () => api('/workforce/whatsapp/connect', 'POST', cfg),
                'Connected WhatsApp Business Platform.',
              )
              if (res?.ok) setShowSetup(false)
            }}
          >
            <ol className="wf-help-steps">
              <li>
                Open Meta for Developers → WhatsApp → API Setup to copy your{' '}
                <strong>Phone Number ID</strong> and temporary or permanent System User{' '}
                <strong>Access Token</strong>.
              </li>
              <li>
                Approve templates named <code className="wf-code">{cfg.template_prefix}welcome</code>,{' '}
                <code className="wf-code">{cfg.template_prefix}meeting</code>,{' '}
                <code className="wf-code">{cfg.template_prefix}holiday</code>,{' '}
                <code className="wf-code">{cfg.template_prefix}deadline</code>,{' '}
                <code className="wf-code">{cfg.template_prefix}salary</code>,{' '}
                <code className="wf-code">{cfg.template_prefix}confirmation</code>, and{' '}
                <code className="wf-code">{cfg.template_prefix}general</code> (or test with Meta’s{' '}
                <code className="wf-code">hello_world</code>).
              </li>
              <li>
                For delivery receipts (<code className="wf-code">Sent</code> /{' '}
                <code className="wf-code">Delivered</code> / <code className="wf-code">Read</code>),
                configure webhook callback URL <code className="wf-code">{webhookUrl}</code> with HTTPS,
                Verify Token, and App Secret.
              </li>
            </ol>
            <div className="formgrid">
              <Field
                label="Meta Phone Number ID"
                required
                value={cfg.phone_id}
                onChange={(e) => setCfg({ ...cfg, phone_id: e.target.value })}
                placeholder="e.g. 521849201039481"
              />
              <Field
                label="API version"
                required
                value={cfg.version}
                onChange={(e) => setCfg({ ...cfg, version: e.target.value })}
              />
              <Field
                label={wa.tokenHint ? `Access token (leave blank to keep ${wa.tokenHint})` : 'Access token'}
                type="password"
                required={!wa.tokenHint}
                value={cfg.token}
                onChange={(e) => setCfg({ ...cfg, token: e.target.value })}
                placeholder="EAA..."
              />
              <Field
                label="Template prefix"
                value={cfg.template_prefix}
                onChange={(e) => setCfg({ ...cfg, template_prefix: e.target.value })}
              />
              <Field
                label="WABA ID (optional)"
                value={cfg.business_account_id}
                onChange={(e) => setCfg({ ...cfg, business_account_id: e.target.value })}
              />
              <Field
                label={wa.hasVerifyToken ? 'Webhook verify token (saved)' : 'Webhook verify token (optional)'}
                value={cfg.verify_token}
                onChange={(e) => setCfg({ ...cfg, verify_token: e.target.value })}
              />
              <Field
                label={wa.hasAppSecret ? 'Meta App Secret (saved)' : 'Meta App Secret (optional)'}
                type="password"
                value={cfg.app_secret}
                onChange={(e) => setCfg({ ...cfg, app_secret: e.target.value })}
              />
            </div>
            <Notice bad>{formErr}</Notice>
            <div className="buttons">
              <button className="btn primary" disabled={busy}>
                Verify & Connect
              </button>
              <Button type="button" onClick={() => setShowSetup(false)}>
                Close
              </Button>
            </div>
          </form>
        )}

        {showTest && wa.cloudConnected && (
          <form
            className="wf-setup-box"
            onSubmit={async (e) => {
              e.preventDefault()
              setTestResult(null)
              const payload = {
                template_name: testForm.template_name,
                language_code: testForm.language_code,
                ...(testForm.worker_id
                  ? { worker_id: Number(testForm.worker_id) }
                  : { mobile: testForm.mobile }),
              }
              const res = await runAction(
                () => api('/workforce/whatsapp/test', 'POST', payload),
                'WhatsApp test message accepted by Meta Graph API.',
              )
              if (res) setTestResult(res)
            }}
          >
            <div className="formgrid">
              <Field label="Authorized worker (consented)">
                <select
                  value={testForm.worker_id}
                  onChange={(e) => setTestForm({ ...testForm, worker_id: e.target.value })}
                >
                  <option value="">Enter authorized test number manually</option>
                  {eligibleWorkers.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.mobile})
                    </option>
                  ))}
                </select>
              </Field>
              {!testForm.worker_id && (
                <Field
                  label="Authorized test mobile"
                  required
                  value={testForm.mobile}
                  onChange={(e) => setTestForm({ ...testForm, mobile: e.target.value })}
                  placeholder="+919876543210"
                />
              )}
              <Field
                label="Meta approved template name"
                required
                value={testForm.template_name}
                onChange={(e) => setTestForm({ ...testForm, template_name: e.target.value })}
              />
              <Field
                label="Template language code"
                required
                value={testForm.language_code}
                onChange={(e) => setTestForm({ ...testForm, language_code: e.target.value })}
              />
            </div>
            {testResult && (
              <Notice>
                Meta API accepted test send to {testResult.to} · Message ID:{' '}
                <code className="wf-code">{testResult.messageId}</code>
              </Notice>
            )}
            <Notice bad>{formErr}</Notice>
            <div className="buttons">
              <button className="btn primary" disabled={busy}>
                Send real test
              </button>
              <Button type="button" onClick={() => setShowTest(false)}>
                Close
              </Button>
            </div>
          </form>
        )}
      </div>

      <div className="wf-conn-card">
        <div className="wf-conn-head">
          <div>
            <strong>WhatsApp Web / Click-to-Chat (Manual Linked Device)</strong>
            <div>
              <small>Official linked-device QR session · Sends manually one chat at a time</small>
            </div>
          </div>
          <span className="wf-pill">Manual send only</span>
        </div>
        <ol className="wf-help-steps">
          <li>
            Open{' '}
            <a target="_blank" rel="noreferrer" href="https://web.whatsapp.com/">
              WhatsApp Web
            </a>{' '}
            in a browser tab on this device.
          </li>
          <li>
            On your phone open WhatsApp → <strong>Linked devices</strong> →{' '}
            <strong>Link a device</strong> and scan the official WhatsApp Web QR code once.
          </li>
          <li>
            Use <strong>Send notification → WhatsApp click-to-chat</strong>, then press{' '}
            <strong>Open chat</strong> in Notification History and click Send in WhatsApp Web.
          </li>
        </ol>
      </div>
    </div>
  )
}

export function Workforce() {
  const { data: d, error, refresh } = useData(path, true),
    { notify } = useApp(),
    [tab, go] = useState('workers'),
    [modal, set] = useState(''),
    [row, select] = useState(null),
    [find, search] = useState(''),
    [instruction, type] = useState('')
  useEffect(() => {
    if (!d?.deliveries?.some((x) => ['Queued', 'Processing'].includes(x.state))) return
    const timer = setInterval(() => {
      refresh().catch(() => {})
    }, 2500)
    return () => clearInterval(timer)
  }, [d?.deliveries, refresh])
  if (!d) return <Load error={error} refresh={refresh} />
  const close = () => {
      set('')
      select(null)
    },
    save = async (p, method, v) => {
      const r = await api(path + p, method, v)
      await refresh()
      notify(r.summary || ('count' in r ? r.count + ' record(s) processed.' : 'Saved.'))
      return r
    },
    open = (name, w = null) => {
      select(w)
      set(name)
    }
  const toggle = (k, val) => save('/settings', 'PATCH', { [k]: val })
  const campaigns = d.campaigns || []
  return (
    <div className="wf-page">
      <PageHead
        title="Workforce"
        action={
          <Button kind="primary" onClick={() => open('worker')}>
            <Plus size={16} />
            Add worker
          </Button>
        }
      >
        Workers, notifications and salary records for {d.period}.
      </PageHead>
      <Notice bad>{error}</Notice>
      <div className="metrics wf-metrics">
        <div>
          <span>Workers</span>
          <strong>{d.metrics.total}</strong>
          <small className="wf-metric-sub">Active workers: {d.metrics.active}</small>
        </div>
        <div>
          <span>Configured monthly expense</span>
          <strong>{fmt(d.metrics.expense)}</strong>
          <small className="wf-metric-sub">Active worker salaries</small>
        </div>
        <div>
          <span>Generated payroll ({d.period})</span>
          <strong>{d.metrics.payrollGenerated ? fmt(d.metrics.generated) : 'Not generated'}</strong>
          <small className="wf-metric-sub">
            {d.metrics.payrollGenerated
              ? `${d.metrics.generatedCount} record(s) created`
              : `Upcoming ungenerated: ${fmt(d.metrics.upcoming)}`}
          </small>
        </div>
        <div>
          <span>Verified paid</span>
          <strong>{fmt(d.metrics.paid)}</strong>
          <small className="wf-metric-sub">Verified salary receipts</small>
        </div>
        <div>
          <span>Pending generated payroll</span>
          <strong>{fmt(d.metrics.pending)}</strong>
          <small className="wf-metric-sub">
            {d.metrics.payrollGenerated ? 'Generated balance unpaid' : 'Generate payroll to track dues'}
          </small>
        </div>
        <div>
          <span>Scheduled reminders</span>
          <strong>{d.metrics.scheduled}</strong>
          <small className="wf-metric-sub">
            WhatsApp API: {d.providers.cloud ? 'Connected' : 'Disconnected'}
          </small>
        </div>
      </div>
      <div className="buttons">
        <Button onClick={() => open('import')}>
          <Upload size={15} />
          Import Excel
        </Button>
        <Button onClick={() => open('compose')}>
          <Send size={15} />
          Send notification
        </Button>
        <Button onClick={() => go('payments')}>
          <Wallet size={15} />
          View payments
        </Button>
      </div>
      <nav className="tabs wf-tabs" aria-label="Workforce sections">
        {Object.entries(labels).map(([k, t]) => (
          <button
            key={k}
            aria-current={tab === k ? 'page' : undefined}
            className={tab === k ? 'sel' : ''}
            onClick={() => go(k)}
          >
            {t}
          </button>
        ))}
      </nav>
      {tab === 'workers' && (
        <section className="card tablecard">
          <div className="toolbar">
            <input
              aria-label="Search workers"
              placeholder="Search name, worker ID or department"
              value={find}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <div className="scrolltable">
            <table>
              <thead>
                <tr>
                  {['Worker', 'Department', 'Contact', 'Salary', 'Status', 'Actions'].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.workers
                  .filter((w) =>
                    (w.code + ' ' + w.name + ' ' + w.department)
                      .toLowerCase()
                      .includes(find.toLowerCase()),
                  )
                  .map((w) => (
                    <tr key={w.id}>
                      <td>
                        {w.name}
                        <small>
                          {w.code} · {w.designation}
                        </small>
                      </td>
                      <td>{w.department || '—'}</td>
                      <td>
                        {w.email || '—'}
                        <small>{w.mobile}</small>
                      </td>
                      <td>{fmt(w.salary_paise)}</td>
                      <td>
                        {w.active ? 'Active' : 'Inactive'}
                        <small>{w.consent ? 'Consented' : 'No consent'}</small>
                      </td>
                      <td>
                        <Button onClick={() => open('worker', w)}>Edit</Button>{' '}
                        <Button
                          onClick={() =>
                            save('/workers/' + w.id, 'PATCH', { ...w, active: !w.active })
                          }
                        >
                          {w.active ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!d.workers.length && <Empty>Add your first worker or import a spreadsheet.</Empty>}
        </section>
      )}
      {tab === 'notifications' && (
        <>
          <section className="card">
            <h2>Communication connections</h2>
            <WhatsAppConnectionCard d={d} refresh={refresh} notify={notify} />
          </section>
          <section className="card">
            <h2>Notification history</h2>
            {campaigns.length ? (
              campaigns.map((c) => (
                <div className="wf-campaign" key={c.id}>
                  <div className="wf-conn-head">
                    <div>
                      <strong>{c.title}</strong>
                      <div>
                        <small>
                          {channels[c.channel]} · {String(c.created_at || c.run_at || '').slice(0, 19).replace('T', ' ')} UTC
                          {c.rule_name && c.rule_name !== 'explicit' ? ` · Rule: ${c.rule_name}` : ''}
                        </small>
                      </div>
                    </div>
                  </div>
                  <div className="wf-campaign-msg">{c.body}</div>
                  <div className="wf-count-row">
                    <span className="wf-pill">Selected: {c.counts.selected}</span>
                    {c.counts.submitted + c.counts.sent > 0 && (
                      <span className="wf-pill info">
                        Submitted: {c.counts.submitted + c.counts.sent}
                      </span>
                    )}
                    {c.counts.delivered + c.counts.read > 0 && (
                      <span className="wf-pill ok">
                        Delivered: {c.counts.delivered + c.counts.read}
                        {c.counts.read > 0 ? ` (${c.counts.read} read)` : ''}
                      </span>
                    )}
                    {c.counts.failed > 0 && <span className="wf-pill bad">Failed: {c.counts.failed}</span>}
                    {c.counts.uncertain > 0 && (
                      <span className="wf-pill warn">Uncertain: {c.counts.uncertain}</span>
                    )}
                    {c.counts.manual > 0 && <span className="wf-pill warn">Manual: {c.counts.manual}</span>}
                    {c.counts.queued + c.counts.scheduled + c.counts.processing > 0 && (
                      <span className="wf-pill warn">
                        Pending: {c.counts.queued + c.counts.scheduled + c.counts.processing}
                      </span>
                    )}
                  </div>
                  <div className="wf-recip-list">
                    {c.recipients.map((j) => (
                      <div className="wf-recip-row" key={j.id}>
                        <div className="wf-recip-main">
                          <strong>
                            {j.name || 'Workspace owner'} · {c.title}
                          </strong>
                          <small>
                            {j.destination}
                            {j.provider_id ? ` · ID: ${j.provider_id}` : ''}
                          </small>
                          {j.detail && <small>{j.detail}</small>}
                        </div>
                        <div className="buttons">
                          <span className={'wf-pill ' + stateTone(j.state)}>{j.state}</span>
                          {j.state === 'Manual send required' && (
                            <Button
                              onClick={async () => {
                                const r = await api(path + '/deliveries/' + j.id + '/manual', 'POST', {})
                                window.location.assign(r.url)
                              }}
                            >
                              Open chat
                            </Button>
                          )}
                          {j.state === 'Failed' && (
                            <Button onClick={() => save('/deliveries/' + j.id + '/retry', 'POST', {})}>
                              Retry
                            </Button>
                          )}
                          {['Manual send required', 'Queued', 'Scheduled'].includes(j.state) && (
                            <Button onClick={() => save('/deliveries/' + j.id + '/cancel', 'POST', {})}>
                              Cancel
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            ) : (
              <Empty>No notifications yet.</Empty>
            )}
          </section>
        </>
      )}
      {tab === 'payments' && (
        <section className="card">
          <div className="split">
            <h2>Monthly payroll ({d.period})</h2>
            <Button onClick={() => save('/payroll', 'POST', {})}>Generate this month</Button>
          </div>
          {!d.metrics.payrollGenerated ? (
            <Notice>
              Payroll for {d.period} has not been generated yet. Configured active salaries total{' '}
              {fmt(d.metrics.expense)}. Click <strong>Generate this month</strong> to create salary
              records before recording verified payments.
            </Notice>
          ) : (
            <Notice>
              Generated: {fmt(d.metrics.generated)} · Verified paid: {fmt(d.metrics.paid)} ·
              Outstanding: {fmt(d.metrics.pending)}
              {BigInt(d.metrics.upcoming || 0) > 0n
                ? ` · Additional upcoming ungenerated: ${fmt(d.metrics.upcoming)}`
                : ''}
            </Notice>
          )}
          <div className="scrolltable">
            <table>
              <thead>
                <tr>
                  {['Worker', 'Period', 'Salary', 'Paid', 'Pending', 'Due', 'Status', ''].map(
                    (k) => (
                      <th key={k}>{k}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {d.ledger.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.period}</td>
                    <td>{fmt(p.amount)}</td>
                    <td>{fmt(p.paid)}</td>
                    <td>{fmt(BigInt(p.amount) - BigInt(p.paid))}</td>
                    <td>{p.due}</td>
                    <td>{p.paid == p.amount ? 'Paid' : Number(p.paid) ? 'Partial' : 'Pending'}</td>
                    <td>
                      <Button disabled={p.paid == p.amount} onClick={() => open('payment', p)}>
                        Record payment
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!d.ledger.length && <Empty>Generate payroll after adding worker salaries.</Empty>}
          {d.payments.length > 0 && (
            <>
              <h3>Verified salary payments</h3>
              {d.payments.map((p) => (
                <div className="listrow" key={p.id}>
                  <span>
                    {p.name} · {fmt(p.amount)}
                    <small>
                      {p.received} · {p.period} · {p.reference}
                    </small>
                  </span>
                </div>
              ))}
            </>
          )}
        </section>
      )}
      {tab === 'automation' && (
        <>
          <section className="card">
            <div className="split">
              <h2>Workforce Autopilot</h2>
              <Button onClick={() => toggle('paused', !d.settings.paused)}>
                <Power size={15} />
                {d.settings.paused ? 'Release emergency pause' : 'Emergency pause'}
              </Button>
            </div>
            {Object.entries(rules).map(([k, l]) => (
              <div className="listrow" key={k}>
                <span>{l}</span>
                <Button aria-pressed={!!d.settings[k]} onClick={() => toggle(k, !d.settings[k])}>
                  {d.settings[k] ? 'On' : 'Off'}
                </Button>
              </div>
            ))}
            <Field label="Default communication channel">
              <select
                value={d.settings.channel}
                onChange={(e) =>
                  toggle('channel', e.target.value).catch((ex) => notify(ex.message, true))
                }
              >
                {Object.entries(channels).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
            <form
              key={d.settings.timezone}
              onSubmit={(e) => {
                e.preventDefault()
                toggle('timezone', new FormData(e.currentTarget).get('timezone')).catch((ex) =>
                  notify(ex.message, true),
                )
              }}
            >
              <Field
                label="Workspace timezone"
                name="timezone"
                required
                defaultValue={d.settings.timezone}
              />
              <button className="btn" type="submit">
                Save timezone
              </button>
            </form>
          </section>
          <section className="card">
            <div className="split">
              <h2>Scheduled reminders</h2>
              <Button onClick={() => open('schedule')}>Create reminder</Button>
            </div>
            {d.reminders.map((r) => (
              <div className="listrow" key={r.id}>
                <span>
                  {r.spec.title}
                  <small>
                    {r.next_local.replace('T', ' ')} · {d.settings.timezone} · {r.frequency}
                  </small>
                </span>
                <Button onClick={() => save('/reminders/' + r.id + '/cancel', 'POST', {})}>
                  Cancel
                </Button>
              </div>
            ))}
          </section>
          <section className="card">
            <h2>Workforce assistant</h2>
            <Field label="Owner instruction">
              <input
                value={instruction}
                onChange={(e) => type(e.target.value)}
                placeholder="Show this month’s pending salaries"
              />
            </Field>
            <Button
              disabled={!instruction.trim()}
              onClick={async () => {
                await save('/assistant', 'POST', { instruction, key: crypto.randomUUID() })
                type('')
              }}
            >
              Run instruction
            </Button>
          </section>
        </>
      )}
      <details className="card">
        <summary>Recent workforce activity</summary>
        {d.activity.map((a, i) => (
          <div className="listrow" key={i}>
            <span>{a.description}</span>
            <small>{a.created_at} UTC</small>
          </div>
        ))}
        {!d.activity.length && <Empty>No activity yet.</Empty>}
      </details>
      {modal === 'worker' && <WorkerEditor {...{ d, row, save, close }} />}
      {modal === 'import' && <Importer {...{ d, save, close }} />}
      {['compose', 'schedule'].includes(modal) && (
        <Composer
          {...{ d, save, close }}
          scheduled={modal === 'schedule'}
          onOpenConnections={() => go('notifications')}
        />
      )}{' '}
      {modal === 'payment' && <Payment {...{ d, row, save, close }} />}
    </div>
  )
}
