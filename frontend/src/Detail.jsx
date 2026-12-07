import React, { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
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
  Trash2,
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
    [msg, status] = useState(''),
    [confirmMsg, setConfirmMsg] = useState(null),
    { notify } = useApp()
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
                  <div className="buttons">
                    <small>{stamp(e.created_at)}</small>
                    <button
                      type="button"
                      className="icon danger"
                      aria-label={'Delete message ' + e.subject}
                      onClick={() => setConfirmMsg(e)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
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
      {confirmMsg && (
        <Modal title="Delete this message?" onClose={() => setConfirmMsg(null)}>
          <p>
            Remove “{confirmMsg.subject}” from this conversation history? Your invoice balance and
            payment ledger stay untouched.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmMsg(null)}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                await api('/inbox/' + i.id + '/messages/' + confirmMsg.id, 'DELETE')
                setConfirmMsg(null)
                notify('Message deleted.')
                await refresh()
              }}
            >
              <Trash2 size={15} /> Delete message
            </Button>
          </div>
        </Modal>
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
    nav = useNavigate(),
    { data: i, error, refresh } = useData('/invoices/' + id, true),
    { data: s } = useData('/settings'),
    { notify } = useApp(),
    [form, setForm] = useState(''),
    [confirmDoc, setConfirmDoc] = useState(null),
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
          <div className="buttons">
            {(i.emails.length > 0 || i.approvals.some((d) => d.state === 'Pending')) && (
              <Button kind="quiet danger" onClick={() => setForm('clear-chat')}>
                <Trash2 size={14} />
                Delete chat
              </Button>
            )}
            <Button
              disabled={closed || !!i.pending || !s?.active}
              onClick={() => mutate('/agent/run', { invoice_id: i.id })}
            >
              <Mail size={14} />
              Prepare reminder
            </Button>
          </div>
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
            <button
              type="button"
              className="icon danger"
              aria-label={'Delete ' + d.name}
              onClick={() => setConfirmDoc(d)}
            >
              <Trash2 size={15} />
            </button>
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
      <div className="buttons">
        {!i.archived && (
          <Button kind="quiet" onClick={() => setForm('archive')}>
            <Archive size={15} />
            Archive invoice
          </Button>
        )}
        <Button kind="quiet danger" onClick={() => setForm('delete')}>
          <Trash2 size={15} />
          Delete invoice
        </Button>
      </div>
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
      {form === 'delete' && (
        <Modal title={`Delete invoice ${i.number}?`} onClose={() => setForm('')}>
          <p>
            This permanently removes invoice {i.number}, uploaded PDFs and documents, inbox chats,
            payment history, commitments and agent activity.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setForm('')}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                await api('/invoices/' + id, 'DELETE')
                setForm('')
                notify(`Deleted invoice ${i.number}.`)
                nav('/app/invoices')
              }}
            >
              <Trash2 size={15} /> Delete invoice
            </Button>
          </div>
        </Modal>
      )}
      {form === 'clear-chat' && (
        <Modal title="Delete this conversation?" onClose={() => setForm('')}>
          <p>
            This clears all emails, pending drafts and open inbox reviews for {i.number}. The
            invoice and payment ledger remain intact.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setForm('')}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                await api('/inbox/' + id, 'DELETE')
                setForm('')
                notify('Conversation deleted.')
                await refresh()
              }}
            >
              <Trash2 size={15} /> Delete chat
            </Button>
          </div>
        </Modal>
      )}
      {confirmDoc && (
        <Modal title="Delete document?" onClose={() => setConfirmDoc(null)}>
          <p>Permanently remove “{confirmDoc.name}” ({confirmDoc.kind}) from invoice {i.number}?</p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmDoc(null)}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                await api('/invoices/' + id + '/documents/' + confirmDoc.id, 'DELETE')
                setConfirmDoc(null)
                notify('Document deleted.')
                await refresh()
              }}
            >
              <Trash2 size={15} /> Delete document
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
function Thread({ id, simulated, onDeleted }) {
  const { data: i, error, refresh } = useData('/inbox/' + id, true),
    [confirmClear, setConfirmClear] = useState(false),
    { notify } = useApp()
  if (!i) return <Load error={error} refresh={refresh} />
  return (
    <div className="thread">
      <div className="split">
        <div>
          <h2>{i.buyer}</h2>
          <InvoiceLink id={i.id}>{i.number}</InvoiceLink>
        </div>
        <div className="buttons">
          <Badge>{i.recovery}</Badge>
          <Button kind="quiet danger" onClick={() => setConfirmClear(true)}>
            <Trash2 size={14} /> Delete chat
          </Button>
        </div>
      </div>
      <Conversation i={i} refresh={refresh} simulated={simulated} />
      <details>
        <summary>Analysis & next actions</summary>
        <Reviews i={i} refresh={refresh} />
        <ActivityList rows={i.agent_actions.slice(0, 4)} />
      </details>
      {confirmClear && (
        <Modal title="Delete this conversation?" onClose={() => setConfirmClear(false)}>
          <p>
            This permanently deletes all messages, pending drafts and open inbox reviews for{' '}
            {i.number}. The invoice and payment records remain intact.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmClear(false)}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                await api('/inbox/' + i.id, 'DELETE')
                setConfirmClear(false)
                notify('Conversation deleted.')
                await onDeleted()
              }}
            >
              <Trash2 size={15} /> Delete chat
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
export function InboxPage() {
  const { data: rows, error, refresh } = useData('/inbox', true),
    { data: s } = useData('/settings', true),
    [filter, set] = useState('All conversations'),
    [params, setParams] = useSearchParams(),
    [confirmClearAll, setConfirmClearAll] = useState(false),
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
          <div className="buttons">
            {rows.length > 0 && (
              <Button kind="quiet danger" onClick={() => setConfirmClearAll(true)}>
                <Trash2 size={15} />
                Clear all chats
              </Button>
            )}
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
          </div>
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
          <Thread
            key={selected.id}
            id={selected.id}
            simulated={s?.transport === 'Simulated'}
            onDeleted={async () => {
              setParams({})
              await refresh()
            }}
          />
        ) : (
          <Empty>Your invoice conversations appear here.</Empty>
        )}
      </div>
      {confirmClearAll && (
        <Modal title="Clear all inbox chats?" onClose={() => setConfirmClearAll(false)}>
          <p>
            This permanently deletes all {rows.length}{' '}
            {rows.length === 1 ? 'conversation' : 'conversations'}, messages, pending drafts and
            open inbox reviews. Your invoices and payment records stay intact.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmClearAll(false)}>
              Cancel
            </button>
            <Button
              kind="danger"
              onClick={async () => {
                const res = await api('/inbox', 'DELETE')
                setConfirmClearAll(false)
                setParams({})
                notify(`Cleared ${res.cleared} ${res.cleared === 1 ? 'conversation' : 'conversations'}.`)
                await refresh()
              }}
            >
              <Trash2 size={15} /> Clear all chats
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
