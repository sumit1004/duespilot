import React, { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  Download,
  FileText,
  ArrowLeft,
  Plus,
  Route,
  Mail,
  Pause,
  Play,
  Pencil,
  Upload,
  Archive,
  Send,
  Inbox as InboxIcon,
  RefreshCw,
  ShieldCheck,
  Paperclip,
} from 'lucide-react'
import {
  useData,
  api,
  useApp,
  Button,
  Load,
  PageHead,
  Notice,
  Modal,
  Field,
  Badge,
  Empty,
  inr,
  day,
  stamp,
  InvoiceLink,
} from './common'
import { InvoiceForm, PaymentForm } from './Entry'
import { ActivityList } from './Workspace'
function Reconcile({ d, refresh }) {
  const [checked, set] = useState(false)
  return (
    <div className="review">
      <strong>Check uncertain email submission</strong>
      <p>
        {d.subject} · {d.address}
      </p>
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />I checked
        the dedicated Sent mailbox for this submission.
      </label>
      <div className="buttons">
        {['Found in Sent', 'No submission found'].map((outcome) => (
          <Button
            key={outcome}
            disabled={!checked}
            onClick={async () => {
              await api('/approvals/' + d.id + '/reconcile', 'POST', { confirmed: true, outcome })
              await refresh()
            }}
          >
            {outcome}
          </Button>
        ))}
      </div>
    </div>
  )
}
function Draft({ d, refresh, id }) {
  const [edit, set] = useState(false),
    [error, err] = useState(''),
    [busy, wait] = useState(false),
    { notify } = useApp()
  async function save(e) {
    e.preventDefault()
    const v = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    try {
      await api('/approvals/' + d.id + '/draft', 'PATCH', { ...v, version: d.version })
      set(false)
      await refresh()
      notify('Draft saved.')
    } catch (ex) {
      err(ex.message)
    } finally {
      wait(false)
    }
  }
  async function decide(action) {
    const r = await api('/approvals/' + d.id + '/' + action, 'POST', { version: d.version })
    await refresh()
    notify(
      r.state === 'Accepted'
        ? 'Submission accepted by Gmail SMTP.'
        : r.state === 'Simulated'
          ? 'Simulated email recorded.'
          : 'Draft rejected.',
    )
  }
  return (
    <article className="draft">
      <div className="split">
        <strong>Email draft</strong>
        <Badge>{d.transport}</Badge>
      </div>
      <small>To {d.address}</small>
      <h3>{d.subject}</h3>
      <p className="pre">{d.body}</p>
      {d.document_id && (
        <a className="textlink" href={'/api/invoices/' + id + '/documents/' + d.document_id}>
          <Paperclip size={14} />
          Original invoice
        </a>
      )}
      <p className="why">{d.reason}</p>
      <div className="buttons">
        <Button kind="primary" onClick={() => decide('approve')}>
          <Send size={15} />
          {d.transport === 'Gmail' ? 'Approve & send' : 'Approve simulation'}
        </Button>
        <Button onClick={() => set(true)}>Edit draft</Button>
        <Button kind="quiet" onClick={() => decide('reject')}>
          Reject
        </Button>
      </div>
      {edit && (
        <Modal title="Edit email draft" onClose={() => set(false)}>
          <form onSubmit={save}>
            <Field
              label="Subject"
              name="subject"
              defaultValue={d.subject}
              maxLength={250}
              required
            />
            <Field label="Message">
              <textarea name="body" defaultValue={d.body} rows={9} required maxLength={6000} />
            </Field>
            <Notice bad>{error}</Notice>
            <button className="btn primary" disabled={busy}>
              Save draft
            </button>
          </form>
        </Modal>
      )}
    </article>
  )
}
export function Conversation({ i, refresh, simulated }) {
  const [reply, set] = useState(''),
    [busy, wait] = useState(false),
    [msg, status] = useState('')
  async function submit(e) {
    e.preventDefault()
    wait(true)
    try {
      const r = await api('/inbox/' + i.id + '/reply', 'POST', { body: reply })
      set('')
      status(r.summary)
      await refresh()
    } catch (ex) {
      status(ex.message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="messages">
        {i.emails.length ? (
          i.emails
            .slice()
            .reverse()
            .map((e) => (
              <article
                className={'message ' + (e.direction === 'Outgoing' ? 'out' : '')}
                key={e.id}
              >
                <div className="split">
                  <strong>{e.direction === 'Incoming' ? i.buyer : 'Your business'}</strong>
                  <small>{stamp(e.created_at)}</small>
                </div>
                <small>
                  {e.direction} · {e.transport}
                  {e.analysis === 'Review' ? ' · Needs review' : ''}
                </small>
                <h4>{e.subject}</h4>
                <p className="pre">{e.body}</p>
                {e.document_id && (
                  <a href={'/api/invoices/' + i.id + '/documents/' + e.document_id}>
                    <Paperclip size={13} /> Invoice attachment
                  </a>
                )}
                {e.attachments?.map((d) => (
                  <a key={d.id} href={'/api/invoices/' + i.id + '/documents/' + d.id}>
                    <Paperclip size={13} />
                    {d.name}
                  </a>
                ))}
              </article>
            ))
        ) : (
          <Empty>No messages in this conversation.</Empty>
        )}
      </div>
      {i.approvals
        .filter((d) => d.state === 'Pending')
        .map((d) => (
          <Draft key={d.id} d={d} id={i.id} refresh={refresh} />
        ))}
      {i.approvals
        .filter((d) => !d.resolution && ['Sending', 'Uncertain'].includes(d.state))
        .map((d) => (
          <Reconcile key={d.id} d={d} refresh={refresh} />
        ))}
      {simulated && !i.archived && (
        <form className="replyform" onSubmit={submit}>
          <Field label="Simulate a buyer reply">
            <textarea
              value={reply}
              onChange={(e) => set(e.target.value)}
              placeholder="Write the buyer’s response…"
              required
              maxLength={12000}
              rows={3}
            />
          </Field>
          <button className="btn" disabled={busy || !reply.trim()}>
            <Send size={14} />
            {busy ? 'Processing…' : 'Add simulated reply'}
          </button>
          <Notice>{msg}</Notice>
        </form>
      )}
    </>
  )
}
function Reviews({ i, refresh }) {
  const rows = i.followup_tasks.filter(
    (t) => t.state === 'Pending' && !['Reminder', 'Commitment'].includes(t.kind),
  )
  return rows.length ? (
    rows.map((t) => (
      <div key={t.id} className="review">
        <strong>{t.kind}</strong>
        <p>{t.detail}</p>
        <Button
          onClick={async () => {
            await api('/tasks/' + t.id + '/resolve', 'POST', {})
            await refresh()
          }}
        >
          Mark reviewed
        </Button>
      </div>
    ))
  ) : (
    <Empty>No open reviews.</Empty>
  )
}
export function Detail() {
  const { id } = useParams(),
    { data: i, error, refresh } = useData('/invoices/' + id, true),
    { data: s } = useData('/settings'),
    { notify } = useApp(),
    [form, setForm] = useState(''),
    [file, pick] = useState(null)
  if (!i) return <Load error={error} refresh={refresh} />
  const closed = i.financial === 'Paid' || !!i.archived
  const mutate = async (path, data = {}) => {
    try {
      const r = await api(path, 'POST', data)
      notify(r.summary || 'Invoice updated.')
    } finally {
      await refresh()
    }
  }
  return (
    <>
      <Link className="back" to="/app/invoices">
        <ArrowLeft size={15} />
        Invoices
      </Link>
      <PageHead
        eyebrow={i.buyer}
        title={i.number}
        action={
          <div className="buttons">
            <Button disabled={!!i.archived} onClick={() => setForm('edit')}>
              <Pencil size={15} />
              Edit invoice
            </Button>
            <Button kind="primary" disabled={closed} onClick={() => setForm('payment')}>
              <Plus size={16} />
              Record payment
            </Button>
          </div>
        }
      >
        {i.email}
      </PageHead>
      <div className="metrics">
        {[
          ['Invoice total', i.total],
          ['Opening paid', i.opening_paid],
          ['Verified payments', i.verified],
          ['Outstanding', i.outstanding],
        ].map(([t, v]) => (
          <div key={t}>
            <span>{t}</span>
            <strong>{inr(v)}</strong>
          </div>
        ))}
      </div>
      <section className="card">
        <div className="split">
          <h2>Invoice details</h2>
          <div className="buttons">
            <Badge>{i.financial}</Badge>
            <Badge>{i.archived ? 'Archived' : i.recovery}</Badge>
          </div>
        </div>
        <div className="factgrid">
          <div>
            <small>Invoice date</small>
            {day(i.issued)}
          </div>
          <div>
            <small>Due date</small>
            {day(i.due)}
          </div>
          <div>
            <small>Days overdue</small>
            {closed ? '—' : i.overdue}
          </div>
          <div>
            <small>Next scheduled review</small>
            {day(
              i.followup_tasks
                .filter((t) => t.state === 'Pending' && ['Reminder', 'Commitment'].includes(t.kind))
                .sort((a, b) => a.due.localeCompare(b.due))[0]?.due,
            )}
          </div>
        </div>
        {i.notes && <p>{i.notes}</p>}
      </section>
      <section className="assistant-card">
        <div className="agent-icon">
          <Route />
        </div>
        <div>
          <h2>Recovery assistant</h2>
          <p>
            {i.agent_actions.find((a) => a.tool === 'agent_completed' || a.tool === 'agent_error')
              ?.summary || 'Run an analysis to review the next action.'}
          </p>
          <small>
            Priority {i.priority} · {i.overdue} days overdue · {i.sent} prior reminders
            {i.missed ? ' · Missed commitment' : ''}
          </small>
        </div>
        <div className="buttons">
          <Button
            kind="primary"
            disabled={closed || !s?.active}
            onClick={() => mutate('/agent/run', { invoice_id: i.id })}
          >
            Run AI analysis
          </Button>
          <Button
            disabled={closed}
            onClick={() => mutate('/invoices/' + id + '/' + (i.paused ? 'resume' : 'pause'))}
          >
            {i.paused ? <Play size={14} /> : <Pause size={14} />} {i.paused ? 'Resume' : 'Pause'}{' '}
            reminders
          </Button>
        </div>
      </section>
      <section className="card">
        <div className="split">
          <h2>Communication timeline</h2>
          <Button
            disabled={closed || !!i.pending || !s?.active}
            onClick={() => mutate('/agent/run', { invoice_id: i.id })}
          >
            <Mail size={14} />
            Prepare reminder
          </Button>
        </div>
        <Conversation i={i} refresh={refresh} simulated={s?.transport === 'Simulated'} />
      </section>
      <div className="overview-grid">
        <section className="card">
          <h2>Owner reviews</h2>
          <Reviews i={i} refresh={refresh} />
        </section>
        <section className="card">
          <h2>Payment commitments</h2>
          {i.payment_commitments.length ? (
            i.payment_commitments.map((c) => (
              <div className="listrow" key={c.id}>
                <div>
                  <strong>{inr(c.amount)}</strong>
                  <small>{day(c.promised_on)}</small>
                </div>
                <Badge>{c.state}</Badge>
              </div>
            ))
          ) : (
            <Empty>No promises recorded.</Empty>
          )}
        </section>
      </div>
      <section className="card">
        <h2>Verified payment history</h2>
        {i.payments.length ? (
          i.payments.map((p) => (
            <div className="listrow" key={p.id}>
              <span>
                <strong>{inr(p.amount)}</strong> · {p.method}
                <small>
                  {p.reference || 'No reference'} · {day(p.paid_on)}
                </small>
              </span>
              {p.document_id && (
                <a href={'/api/invoices/' + id + '/documents/' + p.document_id}>Receipt</a>
              )}
            </div>
          ))
        ) : (
          <Empty>No payments recorded in DuesPilot.</Empty>
        )}
      </section>
      <section className="card">
        <div className="split">
          <h2>Documents & evidence</h2>
          <a className="btn" href={'/api/invoices/' + id + '/evidence'}>
            <Download size={15} />
            Export evidence
          </a>
        </div>
        {i.documents.map((d) => (
          <div className="docrow" key={d.id}>
            <FileText size={17} />
            <span>
              {d.name}
              <small>{d.kind}</small>
            </span>
            {d.mime==='application/pdf'&&<a href={'/api/invoices/'+id+'/documents/'+d.id+'?preview=1'} target="_blank" rel="noreferrer">Preview</a>}
            <a aria-label={'Download '+d.name} href={'/api/invoices/'+id+'/documents/'+d.id}><Download size={15}/></a>
          </div>
        ))}
        <div className="fileform">
          <Field label="Supporting document">
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg"
              onChange={(e) => pick(e.target.files[0])}
            />
          </Field>
          <Button
            disabled={!file}
            onClick={async () => {
              const fd = new FormData()
              fd.set('file', file)
              await mutate('/invoices/' + id + '/documents', fd)
              pick(null)
            }}
          >
            <Upload size={15} />
            Upload evidence
          </Button>
        </div>
      </section>
      <details className="card">
        <summary>Recovery activity</summary>
        <ActivityList rows={i.agent_actions} />
      </details>
      {!i.archived && (
        <Button kind="quiet" onClick={() => setForm('archive')}>
          <Archive size={15} />
          Archive invoice
        </Button>
      )}
      {form === 'edit' && (
        <InvoiceForm existing={i} onSaved={refresh} onClose={() => setForm('')} />
      )}
      {form === 'payment' && (
        <PaymentForm invoice={i} onSaved={refresh} onClose={() => setForm('')} />
      )}
      {form === 'archive' && (
        <Modal title="Archive invoice?" onClose={() => setForm('')}>
          <p>
            This removes {i.number} from active recovery and cancels pending reminders. Its history
            stays available under Archived invoices.
          </p>
          <Button
            onClick={async () => {
              await mutate('/invoices/' + id + '/archive')
              setForm('')
            }}
          >
            Archive invoice
          </Button>
        </Modal>
      )}
    </>
  )
}
function Thread({ id, simulated }) {
  const { data: i, error, refresh } = useData('/inbox/' + id, true)
  if (!i) return <Load error={error} refresh={refresh} />
  return (
    <div className="thread">
      <div className="split">
        <div>
          <h2>{i.buyer}</h2>
          <InvoiceLink id={i.id}>{i.number}</InvoiceLink>
        </div>
        <Badge>{i.recovery}</Badge>
      </div>
      <Conversation i={i} refresh={refresh} simulated={simulated} />
      <details>
        <summary>Analysis & next actions</summary>
        <Reviews i={i} refresh={refresh} />
        <ActivityList rows={i.agent_actions.slice(0, 4)} />
      </details>
    </div>
  )
}
export function InboxPage() {
  const { data: rows, error, refresh } = useData('/inbox', true),
    { data: s } = useData('/settings', true),
    [filter, set] = useState('All conversations'),
    [params, setParams] = useSearchParams(),
    { notify } = useApp()
  if (!rows) return <Load error={error} refresh={refresh} />
  const filtered = rows.filter(
      (i) =>
        filter === 'All conversations' ||
        (filter === 'Needs approval' ? i.pending : i.disputed || i.verifying || i.clarify),
    ),
    selected = filtered.find((i) => String(i.id) === params.get('invoice')) || filtered[0]
  return (
    <>
      <PageHead
        eyebrow="Communications"
        title="Inbox"
        action={
          <Button
            onClick={async () => {
              const r = await api('/inbox/sync', 'POST', {})
              await refresh()
              notify(r.summary || r.imported + ' messages imported.')
            }}
          >
            <RefreshCw size={15} />
            Sync inbox
          </Button>
        }
      >
        {s?.transport === 'Gmail'
          ? 'Gmail · Last synced ' + stamp(s.sync?.last_success)
          : 'Simulated email transport'}
      </PageHead>
      <Notice bad>{s?.sync?.error}</Notice>
      <div className={'inboxgrid ' + (params.has('invoice') ? 'show-thread' : 'show-list')}>
        <button className="mobile-thread-back" onClick={() => setParams({})}>
          <ArrowLeft size={15} />
          Conversations
        </button>
        <section className="threadlist">
          <label className="field">
            <span>Conversations</span>
            <select aria-label="Conversations" value={filter} onChange={(e) => set(e.target.value)}>
              {['All conversations', 'Needs approval', 'Needs review'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          {filtered.length ? (
            filtered.map((i) => (
              <button
                key={i.id}
                className={selected?.id === i.id ? 'selected' : ''}
                onClick={() => setParams({ invoice: String(i.id) })}
              >
                <strong>{i.buyer}</strong>
                <small>
                  {i.number} · {stamp(i.latest?.created_at || i.created_at)}
                </small>
                <span>{i.latest?.body || 'Email awaiting approval'}</span>
              </button>
            ))
          ) : (
            <Empty>No matching conversations.</Empty>
          )}
        </section>
        {selected ? (
          <Thread key={selected.id} id={selected.id} simulated={s?.transport === 'Simulated'} />
        ) : (
          <Empty>Your invoice conversations appear here.</Empty>
        )}
      </div>
    </>
  )
}
