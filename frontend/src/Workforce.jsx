import React, { useState } from 'react'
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
function Composer({ d, save, close, scheduled = false }) {
  const [v, set] = useState({
      title: '',
      template: 'general',
      body: '',
      channel: d.providers[d.settings.channel] ? d.settings.channel : 'manual',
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
            .map((w) => w.id)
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
                <option key={k} value={k} disabled={!d.providers[k]}>
                  {t}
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
                {w.name} · {w.code}
              </label>
            ))}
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
          disabled={busy || !ids.length || !d.providers[v.channel] || !!d.settings.paused}
        >
          {later ? 'Schedule' : v.channel === 'manual' ? 'Prepare chats' : 'Send'} to {ids.length}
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
export function Workforce() {
  const { data: d, error, refresh } = useData(path, true),
    { notify } = useApp(),
    [tab, go] = useState('workers'),
    [modal, set] = useState(''),
    [row, select] = useState(null),
    [find, search] = useState(''),
    [instruction, type] = useState('')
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
        {[
          ['Workers', d.metrics.total],
          ['Active workers', d.metrics.active],
          ['Monthly salary expense', fmt(d.metrics.expense)],
          ['Verified paid', fmt(d.metrics.paid)],
          ['Pending payroll', fmt(d.metrics.pending)],
          ['Scheduled reminders', d.metrics.scheduled],
        ].map(([l, v]) => (
          <div key={l}>
            <span>{l}</span>
            <strong>{v}</strong>
          </div>
        ))}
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
            <p>
              Gmail · {d.providers.email ? d.providers.mailbox : 'Not connected to this workspace'}
            </p>
            {d.providers.email && (
              <Button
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
            )}
            <p>
              WhatsApp Web · Link your phone under Linked devices, then open each chat and press
              Send.{' '}
              <a target="_blank" rel="noreferrer" href="https://web.whatsapp.com/">
                Open WhatsApp Web
              </a>
            </p>
            <p>
              WhatsApp Business Platform ·{' '}
              {d.providers.cloud
                ? 'Configured for approved templates'
                : 'Automatic sending unavailable'}
            </p>
          </section>
          <section className="card">
            <h2>Notification history</h2>
            {d.deliveries.length ? (
              d.deliveries.map((j) => (
                <div className="listrow" key={j.id}>
                  <span>
                    {j.name || 'Workspace owner'} · {j.title}
                    <small>
                      {channels[j.channel]} · {j.state} {j.detail}
                    </small>
                  </span>
                  <div className="buttons">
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
                    {['Manual send required', 'Queued', 'Scheduled'].includes(j.state) && (
                      <Button onClick={() => save('/deliveries/' + j.id + '/cancel', 'POST', {})}>
                        Cancel
                      </Button>
                    )}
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
            <h2>Monthly payroll</h2>
            <Button onClick={() => save('/payroll', 'POST', {})}>Generate this month</Button>
          </div>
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
        <Composer {...{ d, save, close }} scheduled={modal === 'schedule'} />
      )}{' '}
      {modal === 'payment' && <Payment {...{ d, row, save, close }} />}
    </div>
  )
}
