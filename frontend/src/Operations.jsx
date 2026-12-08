import {friendly,workspaceDay,stamp,inr,day,localStamp} from './common'
import React, { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bot, RotateCcw, Send } from 'lucide-react'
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
    [worker, select] = useState(()=>new URLSearchParams(location.search).get('worker')||''),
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
            <h1>Attendance</h1>
            <Link className="btn" to="/app/settings#attendance">
              Configure in Settings
            </Link>
          </div>
          {!(d.attendanceMobileReady ?? d.attendancePublicOriginConfigured) && (
            <Notice>
              {d.attendanceRuntime?.lastError ||
                'Phone location checks need a live public HTTPS attendance origin (run npm run dev:attendance locally).'}{' '}
              You can still record exceptions and export attendance.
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
</section><section className="card">          <details>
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
<div className="toolbar"><Field label="Day" type="date" value={period.length===10?period:''} onChange={e=>setPeriod(e.target.value)}/><Field label="Month" type="month" value={period.slice(0,7)} onChange={e=>setPeriod(e.target.value)}/><Button onClick={()=>setPeriod('')}>All dates</Button></div>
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
                {a.name} · Check-{a.action} · {stamp(a.confirmed)} · {Math.round(a.distance_m)} m from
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
<div className="split"><h1>Tasks</h1><Button kind="primary" onClick={()=>document.getElementById('assignment').showModal()}>Assign task</Button></div><div className="metrics dp-task-counts">{['Open','In Progress','Submitted','Completed','Overdue'].map(k=><div key={k}><span>{k}</span><strong>{d.tasks.filter(t=>k==='Open'?open(t):k==='Overdue'?open(t)&&t.deadline<d.now:t.state===k).length}</strong></div>)}</div>
 <dialog id="assignment" aria-label="Assign task" ref={el=>{if(el&&!el.open&&new URLSearchParams(location.search).get('create')==='task'){el.showModal();const url=new URL(location.href);url.searchParams.delete('create');history.replaceState(history.state,'',url)}}}><div className="split"><h2>Assign task</h2><button className="icon" aria-label="Close assignment" onClick={()=>document.querySelector('#assignment').close()}>×</button></div>          <Form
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
</dialog>      </section>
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
                {t.priority} · Due {localStamp(t.deadline)} · {t.progress}%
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
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [resData, setResData] = useState(null)
  const [errMsg, setErrMsg] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const token = location.hash.slice(1).trim()
    if (!token) {
      setLoadErr('Attendance verification link is missing its token. Open the full link from WhatsApp.')
      setLoading(false)
      return
    }
    api('/attendance/context', 'POST', { token })
      .then((ctx) => {
        setContext(ctx)
        setLoadErr('')
      })
      .catch((e) => setLoadErr(e.message || 'Attendance request unavailable or expired.'))
      .finally(() => setLoading(false))
  }, [])

  function formatGeoError(e) {
    if (e && typeof e.code === 'number') {
      if (e.code === 1) {
        return "Location permission was denied. If you opened this link inside WhatsApp's in-app browser, tap the menu (⋮) and choose 'Open in Chrome' or your phone's default browser, allow Location permission, and tap Verify Location again."
      }
      if (e.code === 2) {
        return 'Location signal is currently unavailable. Turn on GPS / Location Services on your phone (or open this link in Chrome outside WhatsApp) and try again.'
      }
      if (e.code === 3) {
        return 'Location reading timed out. Move near a window or open area and tap Verify Location again.'
      }
    }
    const msg = String(e?.message || 'Unable to verify location.')
    if (/Location accuracy insufficient/i.test(msg)) {
      return msg + ' Step near an open window or outdoors for better GPS accuracy and try again.'
    }
    return msg
  }

  return (
    <main className="auth-page">
      <section className="card" style={{ maxWidth: 460, width: '100%' }}>
        <div className="brand" style={{ marginBottom: 14 }}>
          <img src="/mark.svg" alt="" />
          <span>
            DuesPilot <b>AI</b>
          </span>
        </div>
        <h1 style={{ fontSize: 22, marginBottom: 6 }}>Verify attendance location</h1>
        {loading && <p role="status">Loading attendance request…</p>}
        {loadErr && <Notice bad>{loadErr}</Notice>}
        {!loading && context && (
          <>
            <p style={{ margin: '8px 0 12px' }}>
              <strong>{context.company}</strong> · {context.name} ·{' '}
              <Badge>Check-{context.action}</Badge>
            </p>
            <p style={{ color: 'var(--muted)', fontSize: 13.5, lineHeight: 1.5 }}>
              Tap <strong>Verify Location</strong> below to share a single current GPS reading for
              your check-{context.action}. DuesPilot checks distance once on the server and never
              continuously tracks your location.
            </p>
            {!resData && (
              <Button
                kind="primary"
                onClick={async () => {
                  setErrMsg('')
                  try {
                    if (!navigator.geolocation) {
                      throw Error(
                        'Location access requires a modern browser over HTTPS. Open this link in Chrome or Safari.',
                      )
                    }
                    const p = await new Promise((ok, no) =>
                      navigator.geolocation.getCurrentPosition(ok, no, {
                        enableHighAccuracy: true,
                        maximumAge: 0,
                        timeout: 20000,
                      }),
                    )
                    const r = await api('/attendance/location', 'POST', {
                      token: location.hash.slice(1).trim(),
                      lat: p.coords.latitude,
                      lng: p.coords.longitude,
                      accuracy: p.coords.accuracy,
                      timestamp: Math.round(p.timestamp),
                    })
                    setResData(r)
                  } catch (e) {
                    setErrMsg(formatGeoError(e))
                  }
                }}
              >
                Verify Location
              </Button>
            )}
            {errMsg && <Notice bad>{errMsg}</Notice>}
            {resData && (
              <div
                style={{
                  marginTop: 14,
                  padding: 14,
                  borderRadius: 10,
                  background: '#edf8f2',
                  border: '1px solid #b7dec9',
                }}
              >
                <Notice>{resData.summary}</Notice>
                {resData.challenge && (
                  <div style={{ marginTop: 10 }}>
                    <p style={{ margin: '0 0 8px', fontWeight: 600 }}>
                      Return to your registered WhatsApp chat and reply:
                    </p>
                    <div className="split" style={{ gap: 8 }}>
                      <code style={{ fontSize: 16, fontWeight: 700, padding: '6px 10px', background: 'white', borderRadius: 6, border: '1px solid var(--line)' }}>
                        CONFIRM {resData.challenge}
                      </code>
                      <Button
                        onClick={async () => {
                          try {
                            await navigator.clipboard?.writeText(`CONFIRM ${resData.challenge}`)
                            setCopied(true)
                          } catch {}
                        }}
                      >
                        {copied ? 'Copied' : 'Copy reply'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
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
  'Show pending invoices',
  "Show today's attendance",
  'Show pending salaries',
  'Show open tasks',
  'Generate daily business report',
]


export function Business({section}){
 if(section==='copilot')return <Copilot/>
 return <Insights section={section}/>
}
function Insights({section}){
 const tab=section==='impact'?'Impact':SECTION_TABS[section],
 {data:d,error,refresh}=useData(endpoint,true),
    [reportFeedback, setReportFeedback] = useState('')
  if (!d) return <Load error={error} refresh={refresh} />
  const save = async (p, v) => {
      const r = await api(endpoint + p, 'POST', v)
      await refresh()
      return r
    },
    c = d.cash

return <><PageHead title={tab==='Cash flow'?'Cash Flow':tab}/><Notice bad>{error}</Notice>      {tab === 'Cash flow' && (
        <section className="card">
          <div className="split">
            <h2>Month-end forecast</h2>
            <Badge>Excludes Razorpay Test Mode</Badge>
          </div>
          {c.projected && String(c.projected).startsWith('-') && (
            <Notice bad>
              Potential month-end cash shortage: {c.projected} INR projected based on current snapshot and payroll obligations.
            </Notice>
          )}
          {c.stale && (
            <Notice>
              Cash snapshot is dated {day(c.snapshotDate)}. Update it before relying on this forecast.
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
                <strong>{v === null ? 'Unknown' : inr(v)}</strong>
              </div>
            ))}
          </div>
          <p>
            The conservative balance assumes zero collections. The expected balance adds eligible payment promises due this month. The potential balance assumes all currently due amounts are collected.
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
                <Link to={'/app/invoices/' + i.id}>{i.number}</Link> · {i.buyer} · {inr(i.outstanding)} · due{' '}
                {day(i.due)} {i.disputed ? '· Dispute under review' : ''}{' '}
                {i.paused ? '· Recovery paused' : ''} · Promised INR {i.expected} ·{' '}
                <a href={'/api/invoices/' + i.id + '/evidence'}>Evidence PDF</a>
              </p>
            ))
          ) : (
            <Empty>No open live overdue receivables.</Empty>
          )}
        </section>
      )}

{tab==='Impact'&&<Impact data={d.impact}/>}
{tab==='Reports'&&(<>          <section className="card">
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
                  Generate report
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
            <Link className="textlink" to="/app/settings/reports">Delivery schedule</Link><Report data={d}/>
            <h3>Report delivery history</h3>
            {d.reportsHistory?.length ? (
              <div className="scrolltable">
                <table>
                  <thead>
                    <tr>
                      {['Created', 'Channel', 'Destination', 'Status', 'PDF'].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.reportsHistory.map((r) => (
                      <tr key={r.id}>
                        <td>{stamp(r.created_at)}</td>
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
{tab==='Activity'&&<History data={d}/>}</>}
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



function Copilot() {
  const [draft, set] = useState(() => new URLSearchParams(location.search).get('q') || ''),
    [history, update] = useState([]),
    [busy, wait] = useState(false),
    busyRef = useRef(false)

  async function submitInstruction(rawText, id = crypto.randomUUID(), clearDraft = false) {
    const text = String(rawText || '').trim()
    if (!text || busyRef.current) return
    busyRef.current = true
    wait(true)
    if (clearDraft) set('')
    const item = { text, id }
    try {
      const workforce =
        /^(?:show|list|what).*pending salar|^(?:notify .+ about |(?:send|schedule) .+ to (?:all (?:active )?(?:staff|workers|employees)|.+ department)\b)/i.test(
          text,
        )
      const r = await api(workforce ? '/workforce/assistant' : '/operations/copilot', 'POST', {
        instruction: text,
        key: id,
      })
      const summary = r.summary || r.message
      const status =
        r.status ||
        (/queued/i.test(summary)
          ? 'Queued'
          : /scheduled/i.test(summary)
            ? 'Scheduled'
            : 'Completed')
      update((prev) => [...prev, { ...item, summary, status }])
    } catch (e) {
      update((prev) => [...prev, { ...item, status: 'Failed', summary: e.message }])
    } finally {
      busyRef.current = false
      wait(false)
    }
  }

  return (
    <div className="dp-copilot">
      <PageHead
        title="AI Copilot"
        action={
          <div className="buttons">
            {history.length > 0 && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!busyRef.current) {
                    update([])
                    set('')
                  }
                }}
              >
                <RotateCcw size={14} /> New Chat
              </Button>
            )}
            <Link className="textlink" to="/app/settings/owner">
              WhatsApp access
            </Link>
          </div>
        }
      />
      <section className="card dp-chat">
        <div
          className="dp-log"
          role="log"
          ref={(node) => {
            if (node) node.scrollTop = node.scrollHeight
          }}
        >
          {!history.length && (
            <div className="dp-starters">
              <div className="dp-copilot-welcome">
                <span className="dp-copilot-badge">
                  <Bot size={20} />
                </span>
                <h2>How can I help with your business today?</h2>
                <p>Ask a question or give an instruction in English, Hindi, or Hinglish.</p>
              </div>
              <div className="dp-starter-grid">
                {COPILOT_EXAMPLES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="dp-starter-card"
                    disabled={busy}
                    onClick={() => submitInstruction(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
          {history.map((m, i) => (
            <div key={m.id || i} className="dp-turn">
              <p className="dp-question">{m.text}</p>
              <div className="dp-answer">
                <div className="dp-answer-head">
                  <Badge>{friendly(m.status)}</Badge>
                </div>
                <p className="pre">{m.summary}</p>
                {m.status === 'Failed' && (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => submitInstruction(m.text, m.id)}
                  >
                    Retry
                  </Button>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <p className="dp-thinking" role="status">
              Thinking…
            </p>
          )}
        </div>
        <form
          className="dp-composer"
          onSubmit={(e) => {
            e.preventDefault()
            submitInstruction(draft, undefined, true)
          }}
        >
          <textarea
            aria-label="Message AI Copilot"
            placeholder="Ask about invoices, attendance, salaries, tasks, or reports…"
            rows="2"
            disabled={busy}
            value={draft}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submitInstruction(draft, undefined, true)
              }
            }}
          />
          <button
            type="submit"
            className="btn primary dp-send-btn"
            aria-label="Send instruction"
            disabled={busy || !draft.trim()}
          >
            <Send size={16} />
          </button>
        </form>
      </section>
    </div>
  )
}
function Impact({data}){
 const groups=['Payment recovery','Communication','Workforce operations','Automation efficiency']
 const group=k=>/INR|invoice|collection/i.test(k)?0:/worker submissions|message|document|notification/i.test(k)?1:/task|attendance|worker/i.test(k)?2:3
 return <><div className="dp-columns">{groups.map((title,i)=><section className="card" key={title}><h2>{title}</h2>{Object.entries(data).filter(([k])=>group(k)===i).map(([k,v])=><div className="listrow" key={k}><span>{k==='Worker submissions'?'Worker notifications submitted or delivered':k.replace(' (INR)','')}</span><strong>{k.includes('INR')?inr(v):v}</strong></div>)}{i===3&&<ImpactEstimate data={data}/>}</section>)}</div></>
}
function Report({data}){
 const sections={'Receivables':[],'Workforce':[],'Payroll':[],'Tasks':[],'Attendance':[],'Cash flow':[],'Priorities':[]}
 for(const line of data.report.split('\n').filter(Boolean)){
 if(line.startsWith('Business report'))continue
 const key=/payroll/i.test(line)?'Payroll':/cash|expense/i.test(line)?'Cash flow':/task/i.test(line)?'Tasks':/attendance/i.test(line)?'Attendance':/worker/i.test(line)?'Workforce':'Receivables'
 const [label,value]=line.split(' INR ')
 sections[key].push([label,value?value.replace(/^-?[\d.]+/,v=>inr(v)).replace(/\d{4}-\d\d-\d\d/g,day):''])
 }
 if(data.attendanceSummary)sections.Workforce.push(['Active workers',data.attendanceSummary.activeWorkers])
 data.cash.priorities.slice(0,4).forEach(i=>sections.Priorities.push([i.number+' · '+i.buyer,inr(i.outstanding)]))
 return <div className="dp-report">{Object.entries(sections).map(([label,rows])=><div key={label}><h3>{label}</h3>{rows.length?rows.map(([k,v],i)=><div key={i} className="listrow"><span>{k}</span><b>{v}</b></div>):<small>No entries</small>}</div>)}</div>
}
function History({data}){
 const [filters,set]=useState({module:'',status:'',date:'',text:''}),[index,move]=useState(0)
 const rows=data.unifiedActivity||[]
 const change=(k,v)=>{set({...filters,[k]:v});move(0)}
 const filtered=rows.filter(a=>(!filters.module||filters.module===a.module)&&(!filters.status||filters.status===a.status)&&(!filters.date||workspaceDay(a.created_at)===filters.date)&&[friendly(a.action),a.detail,a.related,a.action].join(' ').toLowerCase().includes(filters.text.toLowerCase()))
 const page=Math.min(index,Math.max(0,Math.ceil(filtered.length/15)-1))
 return <section className="card"><div className="toolbar"><input aria-label="Search activity" placeholder="Search activity" value={filters.text} onChange={e=>change('text',e.target.value)}/><input type="date" aria-label="Activity date" value={filters.date} onChange={e=>change('date',e.target.value)}/>{['module','status'].map(k=><select key={k} aria-label={'Activity '+k} value={filters[k]} onChange={e=>change(k,e.target.value)}><option value="">All {k==='module'?'modules':'statuses'}</option>{[...new Set(rows.map(a=>a[k]).filter(Boolean))].map(v=><option value={v} key={v}>{friendly(v)}</option>)}</select>)}</div>
 {data.incomingReview.map((r,i)=><Notice bad key={i}>Incoming message needs review · {stamp(r.created_at)} · {r.phone} · {r.body}</Notice>)}
 {filtered.slice(page*15,page*15+15).map(a=><details className="dp-event" key={a.uid}><summary><strong>{friendly(a.action)}</strong><span>{a.module} · {a.related}</span><Badge>{friendly(a.status)}</Badge><small>{stamp(a.created_at)}</small></summary><p>{a.detail}</p>{a.failure_reason&&<Notice bad>{a.failure_reason}</Notice>}<small>{a.action} · {a.created_at} UTC</small></details>)}
 {!filtered.length&&<Empty>No matching activity.</Empty>}<div className="split"><small>{filtered.length} events · Page {page+1}</small><div className="buttons"><Button disabled={!page} onClick={()=>move(page-1)}>Previous</Button><Button disabled={(page+1)*15>=filtered.length} onClick={()=>move(page+1)}>Next</Button></div></div></section>
}
