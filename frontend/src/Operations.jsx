import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, useData, Load, Button, Field, Notice, PageHead, Badge, Empty } from './common'
const endpoint = '/operations'
function Form({ children, label, submit, onResult }) {
  const [busy, set] = useState(false),
    [feedback, show] = useState('')
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        const form = e.currentTarget
        set(true)
        show('')
        try {
          const r = await submit(new FormData(form))
          if (onResult) onResult(r)
          show(r?.summary || 'Saved.')
        } catch (ex) {
          show(ex.message)
        } finally {
          set(false)
        }
      }}
    >
      {children}
      <button className="btn primary" disabled={busy}>
        {label}
      </button>
      <Notice>{feedback}</Notice>
    </form>
  )
}
export function OperationsTab({ tab, workers }) {
  const { data: d, error, refresh } = useData(endpoint, true),
    [search, find] = useState(''),
    [status, filter] = useState(''),
    [worker, select] = useState(''),
    [period, setPeriod] = useState(''),
    [requestKey, setKey] = useState(() => crypto.randomUUID())
  if (!d) return <Load error={error} refresh={refresh} />
  const save = async (p, v) => {
    const r = await api(endpoint + p, 'POST', v)
    await refresh()
    return r
  }
  if (tab === 'attendance')
    return (
      <>
        <section className="card">
          <div className="split">
            <h2>Smart Attendance</h2>
            <Link className="btn" to="/app/settings#attendance">
              Configure in Settings
            </Link>
          </div>
          {!d.attendancePublicOriginConfigured && (
            <Notice>
              ATTENDANCE_PUBLIC_ORIGIN is missing or not set to an HTTPS URL. Manual attendance configuration, leave/remote exceptions, and CSV export work locally; live phone GPS links require a public HTTPS origin.
            </Notice>
          )}
          <div className="metrics" style={{ marginTop: 12 }}>
            <div>
              <span>Active workers</span>
              <strong>{d.attendanceSummary?.activeWorkers ?? workers.filter((w) => w.active).length}</strong>
            </div>
            <div>
              <span>Today&apos;s check-ins</span>
              <strong>{d.attendanceSummary?.checkInsToday ?? 0}</strong>
            </div>
            <div>
              <span>Today&apos;s check-outs</span>
              <strong>{d.attendanceSummary?.checkOutsToday ?? 0}</strong>
            </div>
            <div>
              <span>No check-in / Exceptions</span>
              <strong>
                {d.attendanceSummary?.noCheckInToday ?? 0} / {d.attendanceSummary?.exceptionsToday ?? 0}
                {(d.attendanceSummary?.remoteToday || 0) > 0 ? ` (${d.attendanceSummary.remoteToday} remote)` : ''}
              </strong>
            </div>
          </div>
          <p>
            Workers send “check in” or “check out” via the shared WhatsApp session, complete a short-lived single location check, and confirm from their registered WhatsApp chat. This provides location-assisted evidence (never continuous tracking, never anti-spoof guarantees, and never automatic salary deduction).
          </p>
          <Form
            label="Save office location"
            submit={(f) =>
              save('/office', {
                office: f.get('office'),
                ...Object.fromEntries(
                  ['lat', 'lng', 'radius', 'accuracy'].map((k) => [k, Number(f.get(k))]),
                ),
              })
            }
          >
            <Button
              onClick={async (e) => {
                const form = e.currentTarget.form
                const p = await new Promise((ok, no) =>
                  navigator.geolocation.getCurrentPosition(ok, no, {
                    enableHighAccuracy: true,
                    timeout: 20000,
                  }),
                )
                form.elements.lat.value = p.coords.latitude.toFixed(6)
                form.elements.lng.value = p.coords.longitude.toFixed(6)
              }}
            >
              Use my current location
            </Button>
            <div className="formgrid">
              {[
                ['office', 'Office name'],
                ['lat', 'Latitude'],
                ['lng', 'Longitude'],
                ['radius', 'Allowed radius (m)'],
                ['accuracy', 'Maximum uncertainty (m)'],
              ].map(([k, l]) => (
                <Field
                  key={k}
                  label={l}
                  name={k}
                  required
                  defaultValue={d.config[k] ?? ''}
                  type={k === 'office' ? 'text' : 'number'}
                  step="any"
                />
              ))}
            </div>
          </Form>
        </section>
        <section className="card">
          <details>
            <summary>Attendance policy</summary>
            <Form
              label="Save policy"
              submit={(f) =>
                save('/attendance-settings', {
                  enabled: f.has('enabled'),
                  checkin: f.get('start'),
                  checkout: f.get('end'),
                  retention: Number(f.get('days')),
                })
              }
            >
              <label>
                <input
                  name="enabled"
                  type="checkbox"
                  defaultChecked={!!d.attendancePolicy.enabled}
                />
                Enable attendance
              </label>
              <Field
                label="Expected check-in"
                type="time"
                name="start"
                defaultValue={d.attendancePolicy.checkin.slice(0, 5)}
                required
              />
              <Field
                label="Expected check-out"
                type="time"
                name="end"
                defaultValue={d.attendancePolicy.checkout.slice(0, 5)}
                required
              />
              <Field
                label="Location record retention (days)"
                type="number"
                min="7"
                max="730"
                name="days"
                defaultValue={d.attendancePolicy.retention_days}
                required
              />
            </Form>
          </details>
          <details>
            <summary>Record attendance exception</summary>
            <Form
              label="Record exception"
              submit={(f) =>
                save('/exceptions', { ...Object.fromEntries(f), id: Number(f.get('id')) })
              }
            >
              <Field label="Worker">
                <select name="id">
                  {workers.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Date" type="date" name="day" required defaultValue={d.cash.day} />
              <Field label="Method">
                <select name="kind">
                  {[
                    'Remote work',
                    'Approved leave',
                    'Location unavailable',
                    'Owner correction',
                  ].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
              <Field label="Reason" name="note" required minLength="3" />
            </Form>
          </details>
          <h2>Recorded attendance</h2>
          <a href="/api/operations/attendance.csv">Export attendance CSV</a>
          <Field
            label="Filter by day or month"
            value={period}
            placeholder="YYYY-MM or YYYY-MM-DD"
            onChange={(e) => setPeriod(e.target.value)}
          />
          <p>
            {workers.filter((w) => w.active).length} active workers ·{' '}
            {
              new Set(
                d.attendance
                  .filter((a) => a.local_day === d.cash.day && a.action === 'in')
                  .map((a) => a.worker_id),
              ).size
            }{' '}
            workers checked in today ·{' '}
            {
              workers.filter(
                (w) =>
                  w.active &&
                  !d.attendance.some(
                    (a) => a.worker_id === w.id && a.action === 'in' && a.local_day === d.cash.day,
                  ),
              ).length
            }{' '}
            without a recorded check-in
          </p>
          {d.exceptions
            .filter((a) => a.day.startsWith(period))
            .map((a) => (
              <p key={a.id}>
                {a.name} · {a.day} · {a.kind} · {a.note} (owner reviewed)
              </p>
            ))}
          {d.attendance
            .filter((a) => a.local_day.startsWith(period))
            .map((a, i) => (
              <p key={i}>
                {a.name} · Check-{a.action} · {a.confirmed} UTC · {Math.round(a.distance_m)} m from
                office, accuracy ±{Math.round(a.accuracy_m)} m{' '}
                {a.duration != null ? ' · ' + a.duration + ' minutes reported' : ''}
              </p>
            ))}
          {!d.attendance.length && <p>No confirmed attendance yet.</p>}
        </section>
      </>
    )
  const open = (t) => !['Completed', 'Cancelled'].includes(t.state)
  return (
    <>
      <section className="card">
        <h2>Tasks</h2>
        <p>
          {d.tasks.filter(open).length} active ·{' '}
          {d.tasks.filter((t) => open(t) && t.deadline < d.now).length} overdue
        </p>
        <p>
          {['Assigned', 'In Progress', 'Submitted', 'Completed']
            .map((s) => s + ' ' + d.tasks.filter((t) => t.state === s).length)
            .join(' · ')}
        </p>
        <details>
          <summary>Assign task</summary>
          <Form
            label="Assign task"
            submit={async (f) => {
              const file = f.get('file')
              let attachment_id = null
              if (file?.size) {
                const fd = new FormData()
                fd.append('file', file)
                attachment_id = (await api('/workforce/attachments', 'POST', fd)).id
              }
              const r = await save('/tasks', {
                ids: f.getAll('ids').map(Number),
                title: f.get('title'),
                description: f.get('description'),
                deadline: f.get('deadline'),
                priority: f.get('priority'),
                remind: f.has('remind'),
                attachment_id,
                key: requestKey,
              })
              setKey(crypto.randomUUID())
              return { summary: 'Assigned ' + r.ids.map((i) => 'TASK-' + i).join(', ') }
            }}
          >
            <Field label="Task title" name="title" required maxLength={150} />
            <Field label="Description">
              <textarea name="description" />
            </Field>
            <Field label="Workers">
              <select name="ids" multiple required>
                {workers
                  .filter((w) => w.active && w.consent && w.mobile)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} · {w.code}
                    </option>
                  ))}
              </select>
            </Field>
            <Field
              label="Deadline in workspace time"
              name="deadline"
              type="datetime-local"
              required
            />
            <Field label="Priority">
              <select name="priority">
                {['Normal', 'High', 'Low'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="Optional attachment" name="file" type="file" />
            <label>
              <input type="checkbox" name="remind" defaultChecked />
              Deadline reminder
            </label>
          </Form>
        </details>
      </section>
      <section className="card">
        <div className="toolbar">
          <input
            aria-label="Search tasks"
            placeholder="Search tasks"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
          <select
            aria-label="Worker filter"
            value={worker}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">All workers</option>
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Status filter"
            value={status}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">All statuses</option>
            {[
              'Assigned',
              'Acknowledged',
              'In Progress',
              'Blocked',
              'Submitted',
              'Completed',
              'Cancelled',
            ].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        {d.tasks
          .filter(
            (t) =>
              (!worker || t.worker_id == worker) &&
              (!status || t.state === status) &&
              (t.title + ' TASK-' + t.id).toLowerCase().includes(search.toLowerCase()),
          )
          .map((t) => (
            <details key={t.id}>
              <summary>
                TASK-{t.id} · {t.title} · {t.name} · {t.state}
              </summary>
              <p>{t.description}</p>
              <p>
                {t.priority} · Due {t.deadline} · {t.progress}%
              </p>
              {[
                ['original', t.attachment_id],
                ['submission', t.submission_id],
              ].map(([k, id]) =>
                id ? (
                  <p key={k}>
                    <a href={'/api/operations/tasks/' + t.id + '/file/' + k}>Download {k}</a>
                  </p>
                ) : null,
              )}
              {(t.state === 'Submitted'
                ? ['Approve', 'Corrections', 'Cancel']
                : open(t)
                  ? ['Cancel']
                  : []
              ).map((action) => (
                <Button key={action} onClick={() => save('/tasks/' + t.id + '/review', { action })}>
                  {action}
                </Button>
              ))}
              {d.activity
                .filter((a) => a.task_id === t.id)
                .map((a, i) => (
                  <p key={i}>
                    {a.created_at} · {a.kind} · {a.detail}
                  </p>
                ))}
            </details>
          ))}
      </section>
    </>
  )
}
export function AttendanceLink() {
  const [context, setContext] = useState(null)
  useEffect(() => {
    api('/attendance/context', 'POST', { token: location.hash.slice(1) })
      .then(setContext)
      .catch((e) => show(e.message))
  }, [])
  const [result, show] = useState('')
  return (
    <main className="auth-page">
      <section className="card">
        <h1>Verify attendance location</h1>
        {context && (
          <p>
            {context.company} · {context.name} · Check-{context.action}
          </p>
        )}
        <p>
          Share one location reading for this attendance request. You will confirm the result in
          your registered WhatsApp conversation.
        </p>
        <Button
          onClick={async () => {
            try {
              if (!navigator.geolocation)
                throw Error('Use a browser with location access over HTTPS.')
              const p = await new Promise((ok, no) =>
                navigator.geolocation.getCurrentPosition(ok, no, {
                  enableHighAccuracy: true,
                  maximumAge: 0,
                  timeout: 20000,
                }),
              )
              const r = await api('/attendance/location', 'POST', {
                token: location.hash.slice(1),
                lat: p.coords.latitude,
                lng: p.coords.longitude,
                accuracy: p.coords.accuracy,
                timestamp: Math.round(p.timestamp),
              })
              show(r.summary)
            } catch (e) {
              show(e.message)
            }
          }}
        >
          Verify location
        </Button>
        <Notice>{result}</Notice>
      </section>
    </main>
  )
}
const SECTION_TABS = {
  copilot: 'Copilot',
  cash: 'Cash flow',
  reports: 'Reports',
  activity: 'Activity',
}

const COPILOT_EXAMPLES = [
  'Aaj business ka status batao',
  'Pending invoices dikhao',
  'Aaj ki attendance batao',
  'Pending salary kitni hai?',
  'Cash flow status batao',
  'Daily report generate karo',
  'Show open tasks',
]

export function Business({ section = 'copilot' }) {
  const { data: d, error, refresh } = useData(endpoint, true),
    [tab, select] = useState(SECTION_TABS[section] || 'Copilot'),
    [copilotText, setCopilotText] = useState(() => new URLSearchParams(location.search).get('q') || ''),
    [copilotStatus, setCopilotStatus] = useState(null),
    [copilotBusy, setCopilotBusy] = useState(false),
    [activityModule, setActivityModule] = useState('All'),
    [reportFeedback, setReportFeedback] = useState('')
  useEffect(() => {
    select(SECTION_TABS[section] || 'Copilot')
  }, [section])
  if (!d) return <Load error={error} refresh={refresh} />
  const save = async (p, v) => {
      const r = await api(endpoint + p, 'POST', v)
      await refresh()
      return r
    },
    c = d.cash

  async function submitCopilot(e) {
    e.preventDefault()
    if (!copilotText.trim() || copilotBusy) return
    setCopilotBusy(true)
    try {
      const r = await save('/copilot', {
        instruction: copilotText.trim(),
        key: crypto.randomUUID(),
      })
      setCopilotStatus({ status: r.status || 'Completed', summary: r.summary })
    } catch (ex) {
      setCopilotStatus({ status: 'Failed', summary: ex.message })
    } finally {
      setCopilotBusy(false)
    }
  }

  const unifiedRows = d.unifiedActivity || []
  const filteredActivity = unifiedRows.filter(
    (r) => activityModule === 'All' || r.module === activityModule,
  )

  return (
    <>
      <PageHead eyebrow="Business" title={tab === 'Copilot' ? 'Central AI Copilot' : tab}>
        Actual workspace intelligence, cash projections, scheduled reports, and persisted activity logs.
      </PageHead>
      <nav className="tabs">
        {['Copilot', 'Cash flow', 'Reports', 'Activity'].map((t) => (
          <button key={t} className={t === tab ? 'sel' : ''} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </nav>
      {tab === 'Copilot' && (
        <>
          <section className="card">
            <div className="split">
              <h2>Central AI Copilot</h2>
              <Badge>English · Hindi · Hinglish</Badge>
            </div>
            <p>
              Executes authorized workspace actions across receivables, workers, tasks, attendance, payroll, cash flow, and reports. Routine commands run deterministically at zero AI quota cost.
            </p>
            <div className="copilot-chips">
              {COPILOT_EXAMPLES.map((ex) => (
                <button key={ex} type="button" onClick={() => setCopilotText(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            <form onSubmit={submitCopilot}>
              <Field label="Owner instruction">
                <textarea
                  required
                  value={copilotText}
                  onChange={(e) => setCopilotText(e.target.value)}
                  placeholder="Example: Rahul ko sales report ka task assign karo, Aaj business ka status batao, Pending invoices dikhao"
                />
              </Field>
              <Button type="submit" kind="primary" disabled={copilotBusy || !copilotText.trim()}>
                {copilotBusy ? 'Running...' : 'Run instruction'}
              </Button>
            </form>
            {copilotStatus && (
              <div className="copilot-inline-result" style={{ marginTop: 14 }}>
                <div className="split">
                  <strong>Latest execution</strong>
                  <Badge>{copilotStatus.status}</Badge>
                </div>
                <p className="pre" style={{ marginTop: 8 }}>{copilotStatus.summary}</p>
              </div>
            )}
          </section>
          <section className="card">
            <div className="split">
              <h2>Owner WhatsApp commands</h2>
              <Link className="btn" to="/app/settings#owner-commands">
                Manage in Settings
              </Link>
            </div>
            <p>
              {d.config.owner
                ? `Verified owner number ${d.config.owner}. Send COPILOT followed by any instruction via WhatsApp.`
                : 'No verified owner WhatsApp number linked yet.'}
            </p>
          </section>
        </>
      )}
      {tab === 'Cash flow' && (
        <section className="card">
          <div className="split">
            <h2>Cash Flow Intelligence (Month-End Forecast)</h2>
            <Badge>Excludes Razorpay Test Mode</Badge>
          </div>
          {c.projected && String(c.projected).startsWith('-') && (
            <Notice bad>
              Potential month-end cash shortage: {c.projected} INR projected based on current snapshot and payroll obligations.
            </Notice>
          )}
          {c.stale && (
            <Notice>
              Cash snapshot is dated {c.snapshotDate}. Update it before relying on this forecast.
            </Notice>
          )}
          <div className="metrics">
            {[
              ['Cash snapshot', c.cash],
              ['Expected commitments', c.expected],
              ['Generated payroll due', c.payroll],
              ['Estimated additional payroll', c.estimatedPayroll],
              ['Planned expenses', c.expenses],
              ['Conservative balance', c.conservative],
              ['Expected balance', c.projected],
              ['Potential balance (all currently due)', c.potential],
            ].map(([l, v]) => (
              <div key={l}>
                <span>{l}</span>
                <strong>{v === null ? 'Unknown' : '₹' + v}</strong>
              </div>
            ))}
          </div>
          <p>
            Exact integer paise arithmetic only (never estimated by AI). Razorpay Test Mode transactions are strictly excluded from business cash. Conservative balance assumes zero collections; Expected balance adds capped open commitments due this month.
          </p>
          <Form label="Save cash entry" submit={(f) => save('/cash', Object.fromEntries(f))}>
            <Field label="Entry type">
              <select name="kind">
                <option value="snapshot">Available cash snapshot</option>
                <option value="expense">Planned expense</option>
              </select>
            </Field>
            <Field label="Amount (₹)" name="amount" type="number" step=".01" min="0" required />
            <Field label="Date" name="day" defaultValue={c.day} type="date" required />
            <Field label="Note" name="note" />
          </Form>
          <details>
            <summary>MSME delayed payment awareness</summary>
            <p>
              For overdue invoices, review agreed acceptance dates, terms, Udyam registration, and recovery communications before assessing eligibility.
            </p>
            <a href="https://odr.msme.gov.in" target="_blank" rel="noreferrer">
              Official MSME ODR Portal
            </a>{' '}
            ·{' '}
            <a href="https://samadhaan.msme.gov.in" target="_blank" rel="noreferrer">
              MSME Samadhaan Case Status
            </a>
          </details>
          <h3>Explainable recovery priorities</h3>
          <p>Ordered by earliest due date, then largest unpaid live balance.</p>
          {c.priorities.length ? (
            c.priorities.map((i) => (
              <p key={i.id}>
                <Link to={'/app/invoices/' + i.id}>{i.number}</Link> · {i.buyer} · ₹{i.outstanding} · due{' '}
                {i.due} {i.disputed ? '· Dispute under review' : ''}{' '}
                {i.paused ? '· Recovery paused' : ''} · Promised INR {i.expected} ·{' '}
                <a href={'/api/invoices/' + i.id + '/evidence'}>Evidence PDF</a>
              </p>
            ))
          ) : (
            <Empty>No open live overdue receivables.</Empty>
          )}
        </section>
      )}
      {tab === 'Reports' && (
        <>
          <section className="card">
            <div className="split">
              <h2>Business Impact Dashboard</h2>
              <Link className="btn" to="/app/settings#reports">
                Daily schedule in Settings
              </Link>
            </div>
            <ImpactEstimate data={d.impact} />
            <div className="metrics">
              {Object.entries(d.impact).map(([k, v]) => (
                <div key={k}>
                  <span>{k}</span>
                  <strong>{v}</strong>
                </div>
              ))}
            </div>
          </section>
          <section className="card">
            <div className="split">
              <h2>Daily Business Report</h2>
              <div className="buttons">
                <Button
                  kind="primary"
                  onClick={async () => {
                    const r = await save('/report/generate', { key: crypto.randomUUID() })
                    setReportFeedback(r.summary || 'Generated.')
                  }}
                >
                  Generate Report Now
                </Button>
                <a className="btn" href="/api/operations/report.pdf">
                  Download PDF
                </a>
                <Button
                  onClick={async () => {
                    const r = await save('/report', { key: crypto.randomUUID(), channel: 'email' })
                    setReportFeedback(r.summary || 'Queued via Gmail.')
                  }}
                >
                  Deliver via Gmail
                </Button>
                <Button
                  onClick={async () => {
                    const r = await save('/report', { key: crypto.randomUUID(), channel: 'whatsapp_web' })
                    setReportFeedback(r.summary || 'Queued via WhatsApp.')
                  }}
                >
                  Deliver via WhatsApp
                </Button>
              </div>
            </div>
            <Notice>{reportFeedback}</Notice>
            <p style={{ whiteSpace: 'pre-line', marginTop: 12 }}>{d.report}</p>
            <h3>Report delivery history</h3>
            {d.reportsHistory?.length ? (
              <div className="scrolltable">
                <table>
                  <thead>
                    <tr>
                      {['Created (UTC)', 'Channel', 'Destination', 'Status', 'PDF'].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.reportsHistory.map((r) => (
                      <tr key={r.id}>
                        <td>{r.created_at}</td>
                        <td>{r.channel === 'email' ? 'Gmail' : 'WhatsApp'}</td>
                        <td>{r.destination || '—'}</td>
                        <td>
                          <Badge>{r.state || 'Generated'}</Badge>
                          {r.detail ? <small> · {r.detail}</small> : ''}
                        </td>
                        <td>
                          <a href={`/api/operations/reports/${r.id}/pdf`}>PDF</a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No queued or scheduled report deliveries yet.</Empty>
            )}
          </section>
        </>
      )}
      {tab === 'Activity' && (
        <section className="card">
          <div className="split">
            <h2>Live Agent Activity</h2>
            <select
              aria-label="Filter activity module"
              value={activityModule}
              onChange={(e) => setActivityModule(e.target.value)}
            >
              {[
                'All',
                'Gmail',
                'WhatsApp',
                'Recovery',
                'Razorpay',
                'Workforce',
                'Tasks',
                'Attendance',
                'Copilot',
                'Cash Flow',
                'Reports',
              ].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          {d.incomingReview.length > 0 && (
            <div style={{ marginTop: 10 }}>
              {d.incomingReview.map((r, i) => (
                <Notice bad key={'review' + i}>
                  Incoming message needs review ({r.created_at} UTC · {r.phone}): {r.body}
                </Notice>
              ))}
            </div>
          )}
          {filteredActivity.length ? (
            <div className="scrolltable" style={{ marginTop: 12 }}>
              <table>
                <thead>
                  <tr>
                    {['Timestamp (UTC)', 'Module', 'Action', 'Related', 'Status', 'Result'].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredActivity.map((a) => (
                    <tr key={a.uid}>
                      <td>{a.created_at}</td>
                      <td>
                        <Badge>{a.module}</Badge>
                      </td>
                      <td>{a.action}</td>
                      <td>{a.related}</td>
                      <td>
                        <Badge className={a.status === 'Failed' || a.status === 'NeedsReview' ? 'wa-badge failed' : ''}>
                          {a.status}
                        </Badge>
                      </td>
                      <td>
                        {a.detail}
                        {a.failure_reason ? <small className="err-text"> · Failure: {a.failure_reason}</small> : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>No activity recorded for this filter yet.</Empty>
          )}
        </section>
      )}
    </>
  )
}

function ImpactEstimate({ data }) {
  const [minutes, setMinutes] = useState(3)
  const reminders = Number(data['Automated buyer reminders'] || 0)
  return (
    <details>
      <summary>Estimated time saved</summary>
      <Field
        label="Manual preparation minutes per buyer reminder"
        type="number"
        min="0"
        max="120"
        value={minutes}
        onChange={(e) => setMinutes(Math.max(0, Math.min(120, Number(e.target.value))))}
      />
      <p>
        {reminders} recorded automated buyer reminders × {minutes} minutes = {reminders * minutes}{' '}
        estimated minutes saved.
      </p>
      <label>
        Task completion{' '}
        <progress
          value={Number(data['Approved tasks'])}
          max={Math.max(1, Number(data['Assigned tasks']))}
        />{' '}
        {data['Approved tasks']} of {data['Assigned tasks']}
      </label>
    </details>
  )
}
