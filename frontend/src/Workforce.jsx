import React, { useEffect, useState } from 'react'
import { Upload, Send, Wallet, Plus, Power, MessageCircle, Paperclip, X } from 'lucide-react'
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
  whatsapp_web: 'WhatsApp',
  email: 'Gmail',
  manual: 'WhatsApp click-to-chat (Historical)',
  cloud: 'WhatsApp Cloud (Legacy)',
}
const selectableChannels = {
  whatsapp_web: 'WhatsApp',
  email: 'Gmail',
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
function formatBytes(n) {
  const bytes = Number(n || 0)
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

function stateTone(state) {
  if (['Delivered', 'Read'].includes(state)) return 'ok'
  if (['Submitted', 'Sent'].includes(state)) return 'info'
  if (['Failed'].includes(state)) return 'bad'
  if (['Delivery uncertain', 'Paused', 'Scheduled', 'Queued', 'Processing'].includes(state))
    return 'warn'
  return ''
}

function Composer({ d, save, close, scheduled = false, onOpenConnections }) {
  const wa = d.whatsapp || {}
  const initialChannel =
    d.settings.channel === 'email' && d.providers.email ? 'email' : 'whatsapp_web'
  const [v, set] = useState({
      title: '',
      template: 'general',
      body: '',
      channel: initialChannel,
      attachment_id: null,
      ids: [],
      at: '',
      frequency: 'once',
      key: crypto.randomUUID(),
    }),
    [attachment, setAttachment] = useState(null),
    [uploadingAtt, setUploadingAtt] = useState(false),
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
    providerReady =
      v.channel === 'whatsapp_web' ? !!wa.connected : !!d.providers[v.channel]

  async function handleAttachment(file) {
    if (!file) return
    setUploadingAtt(true)
    error('')
    try {
      const fd = new FormData()
      fd.append('file', file)
      const saved = await api('/workforce/attachments', 'POST', fd)
      if (attachment?.id) {
        api('/workforce/attachments/' + attachment.id, 'DELETE').catch(() => {})
      }
      setAttachment(saved)
      set((prev) => ({ ...prev, attachment_id: saved.id }))
    } catch (e) {
      error(e.message)
    } finally {
      setUploadingAtt(false)
    }
  }

  async function removeAttachment() {
    if (!attachment) return
    const oldId = attachment.id
    setAttachment(null)
    set((prev) => ({ ...prev, attachment_id: null }))
    await api('/workforce/attachments/' + oldId, 'DELETE').catch(() => {})
  }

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
              onChange={(e) => set({ ...v, channel: e.target.value })}
            >
              <option value="whatsapp_web">
                WhatsApp{!wa.connected ? ' (Disconnected)' : ''}
              </option>
              {d.providers.email && <option value="email">Gmail</option>}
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
            {v.channel === 'whatsapp_web'
              ? 'WhatsApp is disconnected. Connect WhatsApp by scanning the QR code in Notifications before sending.'
              : 'Gmail is not connected to this workspace.'}{' '}
            {onOpenConnections && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  close()
                  onOpenConnections()
                }}
              >
                Connect WhatsApp
              </button>
            )}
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
              <small>
                No active, consenting workers have a {v.channel === 'email' ? 'valid email' : 'mobile number'}.
              </small>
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
        <Field label="Custom message (optional)">
          <textarea
            value={v.body}
            onChange={(e) => put('body', e.target.value)}
            placeholder="Use {name}, {department} or {company}"
          />
        </Field>
        <Field label="Attach image or document (optional · JPG, PNG, PDF, DOCX, XLSX, CSV, MP4 up to 10 MB)">
          <input
            aria-label="Attachment"
            type="file"
            accept=".jpg,.jpeg,.png,.pdf,.docx,.xlsx,.csv,.mp4"
            disabled={uploadingAtt || busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              handleAttachment(file)
            }}
          />
        </Field>
        {attachment && (
          <div className="wf-att-chip">
            <Paperclip size={14} />
            <span>
              {attachment.name} ({formatBytes(attachment.size_bytes)})
            </span>
            <button
              type="button"
              className="wf-att-clear"
              aria-label="Remove attachment"
              onClick={removeAttachment}
            >
              <X size={14} />
            </button>
          </div>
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
          disabled={busy || uploadingAtt || !ids.length || !providerReady || !!d.settings.paused}
        >
          {later ? 'Schedule' : 'Send notification'} to {ids.length}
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
  const [liveWa, setLiveWa] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const wa = liveWa || d.whatsapp || {}
  const polling = ['initializing', 'qr_ready', 'authenticating'].includes(wa.status)

  useEffect(() => {
    setLiveWa(d.whatsapp || null)
  }, [d.whatsapp])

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
          notify('WhatsApp connected.')
        }
      } catch {}
    }, 2000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [polling, refresh, notify])

  const statusLabel = wa.connected
    ? 'Connected'
    : wa.status === 'qr_ready'
      ? 'Scan QR code'
      : wa.status === 'initializing'
        ? 'Connecting...'
        : wa.status === 'authenticating'
          ? 'Authenticating...'
          : wa.status === 'auth_failure'
            ? 'Authentication failed'
            : wa.status === 'error'
              ? 'Session error'
              : 'Disconnected'
  const statusClass = wa.connected
    ? 'ok'
    : ['auth_failure', 'error'].includes(wa.status)
      ? 'bad'
      : 'warn'

  async function handleConnect() {
    setBusy(true)
    setErr('')
    try {
      const res = await api('/workforce/whatsapp/connect', 'POST', {})
      if (res.whatsapp) setLiveWa(res.whatsapp)
      await refresh()
    } catch (e) {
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
      await refresh()
      notify('WhatsApp disconnected.')
    } catch (e) {
      setErr(e.message)
      notify(e.message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <div className="wf-conn-head">
        <div className="wf-wa-head">
          <span className="wf-wa-icon">
            <MessageCircle size={18} />
          </span>
          <div>
            <h2>Connect WhatsApp</h2>
            <small>{wa.sessionState || statusLabel}</small>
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
            <span>Status</span>
            Connected
          </div>
          <div>
            <span>Session status</span>
            {wa.sessionState || 'Ready'}
          </div>
        </div>
      ) : (
        <p style={{ marginTop: 10 }}>
          Link your WhatsApp account to send worker notifications and attachments automatically.
        </p>
      )}

      {(err || wa.lastError) && <Notice bad>{err || wa.lastError}</Notice>}

      <div className="buttons">
        {!wa.connected ? (
          <Button kind="primary" disabled={busy || polling} onClick={handleConnect}>
            {polling ? 'Waiting for QR scan...' : 'Connect WhatsApp'}
          </Button>
        ) : (
          <Button disabled={busy} onClick={handleDisconnect}>
            Disconnect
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
          <img
            className="wf-qr-img"
            src={wa.qrDataUrl}
            alt="WhatsApp authentication QR code"
          />
          <div>
            <ol className="wf-help-steps">
              <li>Open WhatsApp on your phone.</li>
              <li>Open Linked Devices.</li>
              <li>Scan the QR code.</li>
            </ol>
            {wa.qrExpiresInSeconds > 0 && (
              <small>QR refreshes automatically if it expires ({wa.qrExpiresInSeconds}s).</small>
            )}
          </div>
        </div>
      )}

      {wa.unofficialNotice && (
        <p style={{ marginTop: 12 }}>
          <small>{wa.unofficialNotice}</small>
        </p>
      )}
    </section>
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
            WhatsApp: {d.whatsapp?.connected ? 'Connected' : 'Disconnected'}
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
          <WhatsAppConnectionCard d={d} refresh={refresh} notify={notify} />
          <div className="buttons" style={{ marginBottom: 16 }}>
            <Button kind="primary" onClick={() => open('compose')}>
              <Send size={15} />
              Send Notification
            </Button>
          </div>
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
                          {channels[c.channel] || c.channel} ·{' '}
                          {String(c.created_at || c.run_at || '').slice(0, 19).replace('T', ' ')} UTC
                          {c.rule_name && c.rule_name !== 'explicit' ? ` · Rule: ${c.rule_name}` : ''}
                        </small>
                      </div>
                    </div>
                  </div>
                  <div className="wf-campaign-msg">{c.body}</div>
                  {c.attachment && (
                    <div className="wf-att-chip" style={{ marginBottom: 8 }}>
                      <Paperclip size={13} />
                      <span>
                        {c.attachment.name} ({formatBytes(c.attachment.size_bytes)})
                      </span>
                    </div>
                  )}
                  <div className="wf-count-row">
                    <span className="wf-pill">Selected: {c.counts.selected}</span>
                    {c.counts.queued + c.counts.scheduled + c.counts.processing > 0 && (
                      <span className="wf-pill warn">
                        Queued: {c.counts.queued + c.counts.scheduled + c.counts.processing}
                      </span>
                    )}
                    {c.counts.paused > 0 && <span className="wf-pill warn">Paused: {c.counts.paused}</span>}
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
                    {c.counts.manual > 0 && <span className="wf-pill">Historical manual: {c.counts.manual}</span>}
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
                          {(j.state === 'Failed' || j.state === 'Paused') && c.channel !== 'manual' && (
                            <Button onClick={() => save('/deliveries/' + j.id + '/retry', 'POST', {})}>
                              {j.state === 'Paused' ? 'Resume' : 'Retry'}
                            </Button>
                          )}
                          {['Queued', 'Scheduled', 'Paused'].includes(j.state) && (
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
                value={Object.hasOwn(selectableChannels, d.settings.channel) ? d.settings.channel : 'whatsapp_web'}
                onChange={(e) =>
                  toggle('channel', e.target.value).catch((ex) => notify(ex.message, true))
                }
              >
                {Object.entries(selectableChannels).map(([k, l]) => (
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
