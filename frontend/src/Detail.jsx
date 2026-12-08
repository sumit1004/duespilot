import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Download,
  FileText,
  ArrowLeft,
  Plus,
  Route,
  Mail,
  MessageCircle,
  Pause,
  Play,
  Pencil,
  Upload,
  Archive,
  Send,
  RefreshCw,
  ShieldCheck,
  Paperclip,
  Trash2,
  Copy,
  ExternalLink,
  CreditCard,
  XCircle,
  MoreHorizontal,
  ChevronDown,
  ChevronUp,
  Search,
  Bot,
  Zap,
  CheckCircle2,
  AlertCircle,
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

function splitClientQuote(emailRow) {
  if (emailRow.normalized_body) {
    return {
      clean: emailRow.normalized_body,
      quoted: emailRow.quoted_body || '',
    }
  }
  const raw = String(emailRow.body || '').trim()
  const patterns = [
    /\r?\n\s*On\s+.{5,140}\bwrote:\s*(?:\r?\n|$)/i,
    /\r?\n\s*-{2,}\s*Original Message\s*-{2,}\s*(?:\r?\n|$)/i,
    /\r?\n\s*-{2,}\s*Forwarded message\s*-{2,}\s*(?:\r?\n|$)/i,
    /\r?\n\s*From:\s+[^\r\n]+\r?\n(?:Sent|Date):\s+[^\r\n]+/i,
  ]
  let idx = -1
  for (const p of patterns) {
    const m = p.exec(raw)
    if (m && (idx === -1 || m.index < idx)) idx = m.index
  }
  if (idx > 0) {
    return { clean: raw.slice(0, idx).trim(), quoted: raw.slice(idx).trim() }
  }
  return { clean: raw, quoted: '' }
}

function dayHeading(ts) {
  if (!ts) return ''
  const d = new Date(String(ts).replace(' ', 'T') + (String(ts).includes('Z') ? '' : 'Z'))
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

function friendlySourceLabel(row) {
  const parts = []
  if (row.delivery_mode === 'Automatic') parts.push('Automatically sent')
  else if (row.direction === 'Outgoing') parts.push('Manually approved')
  if (row.processing_source === 'Deterministic' || row.processing_source === 'Template') {
    parts.push('Template processed')
  } else if (row.processing_source === 'AI') {
    parts.push('AI analyzed')
  } else if (row.processing_source === 'Owner') {
    parts.push('Owner composed')
  } else if (row.processing_source === 'Policy') {
    parts.push('Policy filtered')
  }
  return parts
}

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
    wait(true)
    err('')
    try {
      const r = await api('/approvals/' + d.id + '/' + action, 'POST', { version: d.version })
      await refresh()
      notify(
        r.state === 'Accepted'
          ? d.transport === 'WhatsApp'
            ? 'Submitted to WhatsApp Web.'
            : 'Submission accepted by Gmail SMTP.'
          : 'Draft rejected.',
      )
    } catch (ex) {
      err(ex.message)
    } finally {
      wait(false)
    }
  }
  return (
    <article className="draft compact-draft">
      <div className="split">
        <strong>
          {d.transport === 'WhatsApp' ? 'Pending WhatsApp draft' : 'Pending draft'}
          {d.kind === 'Acknowledgement'
            ? ' · Payment Acknowledgement'
            : d.kind === 'PaymentLink'
              ? d.transport === 'WhatsApp'
                ? ' · Payment Link'
                : ' · Payment Link Email'
              : d.payment_link_id
                ? ' · Razorpay Link Attached'
                : ` · ${d.kind}`}
        </strong>
        <div className="buttons">
          {d.processing_source && <Badge>{d.processing_source === 'Deterministic' ? 'Template processed' : 'AI drafted'}</Badge>}
          <Badge>{d.transport}</Badge>
        </div>
      </div>
      <small>
        To {d.address}
        {d.policy_reason ? ` · ${d.policy_reason}` : ''}
      </small>
      <h3>{d.subject}</h3>
      <p className="pre">{d.body}</p>
      {d.document_id && (
        <a className="textlink" href={'/api/invoices/' + id + '/documents/' + d.document_id}>
          <Paperclip size={14} />
          Original invoice attached
        </a>
      )}
      <p className="why">{d.reason}</p>
      <Notice bad>{error}</Notice>
      <div className="buttons">
        <Button kind="primary" disabled={busy} onClick={() => decide('approve')}>
          <Send size={15} />
          Approve & send
        </Button>
        <Button disabled={busy} onClick={() => set(true)}>
          Edit draft
        </Button>
        <Button kind="quiet" disabled={busy} onClick={() => decide('reject')}>
          Reject
        </Button>
      </div>
      {edit && (
        <Modal title={d.transport === 'WhatsApp' ? 'Edit WhatsApp draft' : 'Edit email draft'} onClose={() => set(false)}>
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

function InlineLinkCard({ link, invoice }) {
  if (!link) return null
  return (
    <div className="inline-pay-card">
      <div className="split">
        <span>
          <CreditCard size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          <strong>Razorpay Payment Link</strong> · {invoice.number}
        </span>
        <div className="buttons">
          {(link.is_test || invoice.is_test) && <Badge>Test Mode</Badge>}
          <Badge>{link.status}</Badge>
        </div>
      </div>
      <div className="inline-pay-meta">
        <span>
          Requested: <strong>{inr(link.amount)}</strong>
        </span>
        <span>
          Paid: <strong>{inr(Number(link.amount_paid_paise || 0) / 100)}</strong>
        </span>
        {link.short_url && (
          <a href={link.short_url} target="_blank" rel="noopener noreferrer" className="textlink">
            <ExternalLink size={13} /> Open link
          </a>
        )}
      </div>
    </div>
  )
}

function MessageBubble({ email: e, invoice: i, onDelete }) {
  const [showQuoted, setShowQuoted] = useState(false)
  const [expandedLong, setExpandedLong] = useState(false)
  const { clean, quoted } = splitClientQuote(e)
  const isLong = clean.length > 520
  const displayBody = isLong && !expandedLong ? clean.slice(0, 520) + '…' : clean
  const matchedLink = (i.payment_links || []).find(
    (l) => l.short_url && String(e.body || '').includes(l.short_url),
  )
  const tags = friendlySourceLabel(e)

  const isWa = e.transport === 'WhatsApp'

  return (
    <article className={'conv-bubble ' + (e.direction === 'Outgoing' ? 'out' : 'in')}>
      <div className="dp-bubble-head">
        <div className="bubble-who">
          <strong>{e.direction === 'Incoming' ? i.buyer : 'Your business'}</strong>
          <small className="channel-label">
            {isWa ? <MessageCircle size={12} /> : <Mail size={12} />}
            {e.direction === 'Incoming' ? `Incoming ${e.transport}` : `Outgoing ${e.transport}`}
            {isWa && e.provider_status ? ` · ${e.provider_status}` : ''}
            {e.processing_status && ['Failed', 'Owner review required', 'Retry scheduled'].includes(e.processing_status)
              ? ` · ${e.processing_status}`
              : ''}
          </small>
        </div>
        <div className="dp-bubble-meta">
          {isWa && e.provider_status && (
            <Badge className={e.provider_status === 'Failed' ? 'wa-badge failed' : 'wa-badge'}>
              {e.provider_status}
            </Badge>
          )}
          {tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
          <small className="dp-bubble-time">{stamp(e.created_at)}</small>
          <button
            type="button"
            className="icon danger dp-msg-del"
            aria-label={'Delete message ' + e.subject}
            onClick={() => onDelete(e)}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>
      {e.subject && <h4 className="dp-bubble-subj">{e.subject}</h4>}
      <p className="pre bubble-text">{displayBody}</p>
      {isLong && (
        <button
          type="button"
          className="quote-toggle"
          onClick={() => setExpandedLong(!expandedLong)}
        >
          {expandedLong ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          {expandedLong ? 'Collapse message' : 'Show full message'}
        </button>
      )}
      {quoted && (
        <div className="quote-wrap">
          <button
            type="button"
            className="quote-toggle"
            onClick={() => setShowQuoted(!showQuoted)}
          >
            {showQuoted ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            {showQuoted ? 'Hide quoted history' : 'Show quoted history'}
          </button>
          {showQuoted && <pre className="quoted-history">{quoted}</pre>}
        </div>
      )}
      <InlineLinkCard link={matchedLink} invoice={i} />
      {(e.document_id || e.attachments?.length > 0) && (
        <div className="chip-row">
          {e.document_id && (
            <a className="attach-chip" href={'/api/invoices/' + i.id + '/documents/' + e.document_id}>
              <Paperclip size={12} /> Original invoice PDF
            </a>
          )}
          {e.attachments?.map((d) => (
            <a className="attach-chip" key={d.id} href={'/api/invoices/' + i.id + '/documents/' + d.id}>
              <Paperclip size={12} /> {d.name}
            </a>
          ))}
        </div>
      )}
    </article>
  )
}

function EmailComposer({ i, s, closed, refresh }) {
  const { notify } = useApp()
  const hasOriginal = (i.documents || []).some((d) => d.kind === 'Original')
  const mailboxReady = s?.transport === 'Gmail'
  const canWa = Boolean(i.buyer_phone && i.whatsapp_consent)
  const waConnected = Boolean(s?.whatsapp?.connected)
  const waReady = canWa && waConnected
  const [open, setOpen] = useState(false)
  const [channel, setChannel] = useState(() =>
    i.preferred_channel === 'whatsapp' && waReady ? 'whatsapp' : mailboxReady ? 'gmail' : waReady ? 'whatsapp' : 'gmail',
  )
  const [subject, setSubject] = useState(() => `Regarding Invoice ${i.number}`)
  const [body, setBody] = useState('')
  const [attachOriginal, setAttachOriginal] = useState(false)
  const [includePaymentLink, setIncludePaymentLink] = useState(false)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    setSubject(`Regarding Invoice ${i.number}`)
    setChannel(
      i.preferred_channel === 'whatsapp' && canWa && waConnected
        ? 'whatsapp'
        : mailboxReady
          ? 'gmail'
          : canWa && waConnected
            ? 'whatsapp'
            : 'gmail',
    )
  }, [i.id, i.number, i.preferred_channel, canWa, waConnected, mailboxReady])

  async function sendManual(e) {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      await api(`/inbox/${i.id}/send`, 'POST', {
        channel,
        subject: channel === 'whatsapp' ? `WhatsApp: Invoice ${i.number}` : subject,
        body,
        attachOriginal,
        includePaymentLink: !closed && includePaymentLink,
      })
      setBody('')
      setPreview(false)
      setOpen(false)
      notify(channel === 'whatsapp' ? 'Message submitted via WhatsApp Web.' : 'Email sent via Gmail SMTP.')
      await refresh()
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }

  async function triggerAssist() {
    setBusy(true)
    setErr('')
    try {
      const r = await api('/agent/run', 'POST', {
        invoice_id: i.id,
        intent: i.disputed || i.clarify ? 'Clarification' : 'Reminder',
      })
      notify(r.summary || 'Draft prepared.')
      await refresh()
    } catch (ex) {
      setErr(ex.message)
    } finally {
      setBusy(false)
    }
  }

  const canOpenComposer = mailboxReady || waReady

  return (
    <div className="composer-shell">
      <div className="split">
        <div className="buttons">
          <Button type="button" disabled={!!i.archived || !canOpenComposer} onClick={() => setOpen(!open)}>
            {channel === 'whatsapp' ? <MessageCircle size={14} /> : <Mail size={14} />}{' '}
            {open ? 'Close composer' : 'Write manual reply'}
          </Button>
          {!closed && (
            <Button
              type="button"
              disabled={!!i.pending || !s?.active || busy}
              onClick={triggerAssist}
            >
              <Bot size={14} /> {i.disputed || i.clarify ? 'Prepare clarification' : 'Prepare smart draft'}
            </Button>
          )}
        </div>
        {!canOpenComposer && (
          <small>Connect Gmail or link WhatsApp with buyer consent to message.</small>
        )}
      </div>
      <Notice bad>{err}</Notice>
      {open && (
        <form className="composer-form" onSubmit={sendManual}>
          <div className="channel-tabs" role="group" aria-label="Send channel">
            <button
              type="button"
              className={channel === 'gmail' ? 'active' : ''}
              disabled={!mailboxReady}
              onClick={() => setChannel('gmail')}
            >
              <Mail size={13} /> Gmail
            </button>
            <button
              type="button"
              className={channel === 'whatsapp' ? 'active' : ''}
              disabled={!waReady}
              onClick={() => setChannel('whatsapp')}
            >
              <MessageCircle size={13} /> WhatsApp {canWa ? (waConnected ? '' : '(Disconnected)') : '(No consent)'}
            </button>
          </div>
          {channel === 'gmail' && (
            <Field
              label="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              maxLength={250}
              required
            />
          )}
          {preview ? (
            <div className="composer-preview">
              <small>Preview to {channel === 'whatsapp' ? i.buyer_phone : i.email}</small>
              {channel === 'gmail' && <strong>{subject}</strong>}
              <p className="pre">{body}</p>
            </div>
          ) : (
            <Field label={channel === 'whatsapp' ? `WhatsApp message to ${i.buyer_phone || 'buyer'}` : 'Message'}>
              <textarea
                rows={4}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={`Write a ${channel === 'whatsapp' ? 'WhatsApp ' : ''}message to ${i.buyer}...`}
                maxLength={6000}
                required
              />
            </Field>
          )}
          <div className="composer-checks">
            {hasOriginal && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={attachOriginal}
                  onChange={(e) => setAttachOriginal(e.target.checked)}
                />
                Attach original invoice PDF
              </label>
            )}
            {!closed && s?.payment?.authorized && s?.payment?.enabled && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={includePaymentLink}
                  onChange={(e) => setIncludePaymentLink(e.target.checked)}
                />
                Include Razorpay payment link
              </label>
            )}
          </div>
          <div className="buttons">
            <Button type="button" onClick={() => setPreview(!preview)}>
              {preview ? 'Edit' : 'Preview'}
            </Button>
            <Button
              type="submit"
              kind="primary"
              disabled={busy || !body.trim() || (channel === 'whatsapp' ? !waReady : !mailboxReady)}
            >
              <Send size={14} /> {channel === 'whatsapp' ? 'Send via WhatsApp' : 'Send via Gmail'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}

export function Conversation({ i, s, closed, refresh }) {
  const [confirmMsg, setConfirmMsg] = useState(null)
  const [search, setSearch] = useState('')
  const [channelFilter, setChannelFilter] = useState('all')
  const [visibleLimit, setVisibleLimit] = useState(14)
  const scrollRef = useRef(null)
  const didInitialScrollRef = useRef(null)

  const timeline = useMemo(() => {
    const emailEvents = (i.emails || []).map((e) => ({
      kind: 'email',
      key: 'e-' + e.id,
      at: e.created_at,
      email: e,
    }))
    const payEvents = (i.payments || []).map((p) => ({
      kind: 'system_payment',
      key: 'p-' + p.id,
      at: p.verified_at || p.created_at,
      payment: p,
    }))
    return [...emailEvents, ...payEvents].sort((a, b) =>
      String(a.at || '').localeCompare(String(b.at || '')),
    )
  }, [i.emails, i.payments])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return timeline.filter((item) => {
      if (channelFilter !== 'all') {
        if (item.kind !== 'email' || item.email.transport !== channelFilter) return false
      }
      if (!q) return true
      if (item.kind === 'system_payment') {
        return `${item.payment.provider_payment_id || ''} ${item.payment.amount} ${item.payment.method}`
          .toLowerCase()
          .includes(q)
      }
      return `${item.email.subject} ${item.email.normalized_body || item.email.body} ${item.email.transport}`
        .toLowerCase()
        .includes(q)
    })
  }, [timeline, search, channelFilter])

  const sliced = filtered.length > visibleLimit ? filtered.slice(-visibleLimit) : filtered
  const hiddenCount = Math.max(0, filtered.length - sliced.length)

  const jumpToLatest = () => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  useEffect(() => {
    if (didInitialScrollRef.current !== i.id) {
      didInitialScrollRef.current = i.id
      setTimeout(jumpToLatest, 40)
    }
  }, [i.id, sliced.length])

  let prevDay = ''
  return (
    <div className="conv-workspace">
      <div className="conv-toolbar">
        <div className="channel-tabs dp-seg dp-seg-compact" role="group" aria-label="Filter by channel">
          <span className="sr-only">In this conversation</span>
          {['all', 'Gmail', 'WhatsApp'].map((ch) => (
            <button
              key={ch}
              type="button"
              className={channelFilter === ch ? 'active' : ''}
              onClick={() => setChannelFilter(ch)}
            >
              {ch === 'all' ? 'All' : ch}
            </button>
          ))}
        </div>
        <label className="search conv-search">
          <Search size={14} />
          <input
            aria-label="Search conversation"
            placeholder="Search messages…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="buttons">
          {hiddenCount > 0 && (
            <Button type="button" onClick={() => setVisibleLimit((n) => n + 15)}>
              Load older ({hiddenCount})
            </Button>
          )}
          <Button type="button" onClick={jumpToLatest}>
            Jump to latest
          </Button>
        </div>
      </div>

      <div className="conv-scroll" ref={scrollRef}>
        {sliced.length ? (
          sliced.map((item) => {
            const labelDay = dayHeading(item.at)
            const showDate = labelDay && labelDay !== prevDay
            if (showDate) prevDay = labelDay

            return (
              <React.Fragment key={item.key}>
                {showDate && <div className="date-sep">{labelDay}</div>}
                {item.kind === 'system_payment' ? (
                  <div className="system-event">
                    <CheckCircle2 size={15} className="ok-icon" />
                    <span>
                      <strong>
                        {item.payment.is_test || item.payment.provider_mode === 'test'
                          ? 'Razorpay test payment verified'
                          : `${item.payment.payment_source || 'Verified'} payment recorded`}
                      </strong>{' '}
                      · {inr(item.payment.amount)} via {item.payment.method}
                      {item.payment.provider_payment_id ? ` (${item.payment.provider_payment_id})` : ''}
                    </span>
                    <small>{stamp(item.at)}</small>
                  </div>
                ) : (
                  <MessageBubble email={item.email} invoice={i} onDelete={setConfirmMsg} />
                )}
              </React.Fragment>
            )
          })
        ) : (
          <Empty>No messages in this conversation yet.</Empty>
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

      <EmailComposer i={i} s={s} closed={closed} refresh={refresh} />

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
                await refresh()
              }}
            >
              <Trash2 size={15} /> Delete message
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Reviews({ i, paymentSettings, closed, refresh }) {
  const nav = useNavigate()
  const { notify } = useApp()
  const [busyId, setBusyId] = useState(null)
  const [confirmEnvId, setConfirmEnvId] = useState(null)
  const [revErr, setRevErr] = useState('')
  const rows = i.followup_tasks.filter(
    (t) => t.state === 'Pending' && !['Reminder', 'Commitment'].includes(t.kind),
  )
  const isEnvOrLinkTask = (t) =>
    t.kind === 'Payment Review' ||
    /payment link|test mode|live production|environment|classification/i.test(t.detail || '')
  const canSafeReclassifyToTest =
    paymentSettings?.mode === 'test' &&
    !i.is_test &&
    Number(i.verified || 0) === 0 &&
    !(i.payment_links || []).some(
      (l) => l.provider_mode === 'live' && (Number(l.amount_paid_paise || 0) > 0 || l.status === 'paid'),
    )
  const hasMismatch =
    Boolean(paymentSettings?.enabled && !closed) &&
    ((paymentSettings.mode === 'test' && !i.is_test) || (paymentSettings.mode === 'live' && i.is_test))

  return rows.length ? (
    <>
      <Notice bad>{revErr}</Notice>
      {rows.map((t) => {
        const showEnvActions = isEnvOrLinkTask(t) && !closed
        const busy = busyId === t.id
        return (
          <div key={t.id} className="review">
            <div className="split">
              <strong>{t.kind}</strong>
              {showEnvActions && (
                <Badge>{i.is_test ? 'Test Mode Invoice' : 'Live Business Invoice'}</Badge>
              )}
            </div>
            <p>{t.detail}</p>
            {showEnvActions && (
              <div className="buttons" style={{ marginBottom: 8 }}>
                {hasMismatch && paymentSettings?.mode === 'test' && !i.is_test && (
                  <>
                    {canSafeReclassifyToTest &&
                      (confirmEnvId !== t.id ? (
                        <Button
                          disabled={busy}
                          onClick={() => setConfirmEnvId(t.id)}
                        >
                          Mark as Test Mode Invoice
                        </Button>
                      ) : (
                        <>
                          <Button
                            kind="primary"
                            disabled={busy}
                            onClick={async () => {
                              setBusyId(t.id)
                              setRevErr('')
                              try {
                                await api('/invoices/' + i.id + '/environment', 'POST', {
                                  is_test: true,
                                  confirmed: true,
                                  reason: 'Owner resolved environment review task.',
                                })
                                setConfirmEnvId(null)
                                await refresh()
                                notify(`Invoice ${i.number} reclassified as Test Mode. You can now retry payment link generation.`)
                              } catch (e) {
                                setRevErr(e.message)
                              } finally {
                                setBusyId(null)
                              }
                            }}
                          >
                            Confirm Test Mode
                          </Button>
                          <Button kind="quiet" disabled={busy} onClick={() => setConfirmEnvId(null)}>
                            Cancel
                          </Button>
                        </>
                      ))}
                    <Button
                      disabled={busy}
                      onClick={async () => {
                        setBusyId(t.id)
                        setRevErr('')
                        try {
                          const res = await api('/invoices/' + i.id + '/test-copy', 'POST', {
                            confirmed: true,
                          })
                          notify(`Created isolated Test Mode copy (${res.invoice?.number || 'Test copy'}).`)
                          if (res.id) nav('/app/invoices/' + res.id)
                          else await refresh()
                        } catch (e) {
                          setRevErr(e.message)
                        } finally {
                          setBusyId(null)
                        }
                      }}
                    >
                      Create Test Mode Copy
                    </Button>
                  </>
                )}
                <Button
                  kind={hasMismatch ? 'quiet' : 'primary'}
                  disabled={busy}
                  onClick={async () => {
                    setBusyId(t.id)
                    setRevErr('')
                    try {
                      const res = await api('/invoices/' + i.id + '/payment-link/retry-generation', 'POST', {
                        prepareReply: true,
                      })
                      await refresh()
                      notify(
                        res.duplicatePrevented
                          ? 'Active Razorpay payment link verified (duplicate send prevented).'
                          : res.draftId
                            ? 'Razorpay payment link generated and reply draft prepared.'
                            : 'Razorpay payment link verified and review resolved.',
                      )
                    } catch (e) {
                      setRevErr(e.message)
                    } finally {
                      setBusyId(null)
                    }
                  }}
                >
                  <RefreshCw size={14} /> Retry Payment Link Generation
                </Button>
                <Link className="btn quiet" to="/app/settings?category=integrations">
                  Open Payment Settings
                </Link>
              </div>
            )}
            <Button
              kind={showEnvActions ? 'quiet' : undefined}
              disabled={busy}
              onClick={async () => {
                setBusyId(t.id)
                setRevErr('')
                try {
                  await api('/tasks/' + t.id + '/resolve', 'POST', {})
                  await refresh()
                } catch (e) {
                  setRevErr(e.message)
                } finally {
                  setBusyId(null)
                }
              }}
            >
              Mark reviewed
            </Button>
          </div>
        )
      })}
    </>
  ) : (
    <Empty>No open reviews.</Empty>
  )
}

function RecoveryContextPanel({ i, s, closed, mutate, refresh }) {
  const { notify } = useApp()
  const [busyMode, setBusyMode] = useState(false)
  const [prefPhone, setPrefPhone] = useState(i.buyer_phone || '')
  const [prefConsent, setPrefConsent] = useState(Boolean(i.whatsapp_consent))
  const [prefChannel, setPrefChannel] = useState(i.preferred_channel || 'gmail')
  const [prefBusy, setPrefBusy] = useState(false)
  const [prefErr, setPrefErr] = useState('')
  const eff = i.effective_recovery_mode || { effectiveMode: 'manual', override: 'inherit' }
  const latestRun = (i.agent_runs || [])[0]
  const latestPay = (i.payments || [])[0]
  const nextFollowup = i.followup_tasks
    .filter((t) => t.state === 'Pending' && ['Reminder', 'Commitment'].includes(t.kind))
    .sort((a, b) => a.due.localeCompare(b.due))[0]
  const hasAiErr =
    latestRun?.state === 'Failed' ||
    (i.emails || []).some((e) => ['Failed', 'Owner review required', 'Retry scheduled'].includes(e.processing_status))

  useEffect(() => {
    setPrefPhone(i.buyer_phone || '')
    setPrefConsent(Boolean(i.whatsapp_consent))
    setPrefChannel(i.preferred_channel || 'gmail')
    setPrefErr('')
  }, [i.id, i.buyer_phone, i.whatsapp_consent, i.preferred_channel])

  async function changeOverride(nextVal) {
    setBusyMode(true)
    try {
      await api(`/invoices/${i.id}/recovery-mode`, 'PATCH', { mode: nextVal })
      notify(`Invoice recovery mode updated (${nextVal}).`)
      await refresh()
    } finally {
      setBusyMode(false)
    }
  }

  async function savePreferences(e) {
    e.preventDefault()
    setPrefBusy(true)
    setPrefErr('')
    try {
      await api(`/invoices/${i.id}/preferences`, 'PATCH', {
        phone: prefPhone.trim(),
        whatsapp_consent: prefConsent,
        preferred_channel: prefChannel,
      })
      notify('Buyer communication preferences saved.')
      await refresh()
    } catch (ex) {
      setPrefErr(ex.message || 'Could not update buyer preferences.')
    } finally {
      setPrefBusy(false)
    }
  }

  return (
    <aside className="recovery-rail">
      <section className="card rail-card">
        <div className="split">
          <h2>
            <Zap size={16} /> Recovery context
          </h2>
          <Badge>{eff.effectiveMode === 'automatic' ? 'Automatic' : 'Manual'}</Badge>
        </div>
        <div className="rail-facts">
          <div>
            <small>Recovery state</small>
            <strong>{closed && Number(i.outstanding) === 0 ? 'Recovery completed' : i.recovery}</strong>
          </div>
          <div>
            <small>Invoice recovery mode</small>
            <select
              aria-label="Invoice recovery mode"
              value={i.recovery_mode_override || 'inherit'}
              disabled={busyMode || !!i.archived}
              onChange={(e) => changeOverride(e.target.value)}
            >
              <option value="inherit">Inherit workspace ({s?.recovery_mode === 'automatic' ? 'Automatic' : 'Manual'})</option>
              <option value="manual">Manual approval</option>
              <option value="automatic">Automatic recovery</option>
            </select>
          </div>
          <div>
            <small>Latest recommendation</small>
            <p className="rail-note">
              {latestRun?.summary ||
                i.agent_actions.find((a) => a.tool === 'agent_completed' || a.tool === 'agent_error')?.summary ||
                (closed ? 'Invoice settled cleanly.' : 'Ready for next recovery action.')}
            </p>
          </div>
          <div>
            <small>Next scheduled follow-up</small>
            <strong>{closed ? 'Closed' : nextFollowup ? `${nextFollowup.kind} · ${day(nextFollowup.due)}` : 'None scheduled'}</strong>
          </div>
          <div>
            <small>Recent verified payment</small>
            <strong>
              {latestPay ? `${inr(latestPay.amount)} · ${day(latestPay.paid_on)}` : 'None yet'}
            </strong>
          </div>
          <div>
            <small>Payment gateway</small>
            <strong>
              {!s?.payment?.authorized
                ? 'Payment gateway not connected for this workspace.'
                : s.payment.status}
            </strong>
          </div>
          <div>
            <small>Shared WhatsApp Web</small>
            <strong>
              {s?.whatsapp?.connected
                ? `Connected${s.whatsapp.phoneNumber ? ' · ' + s.whatsapp.phoneNumber : ''}`
                : 'Disconnected (manage in Workforce)'}
            </strong>
          </div>
        </div>
        <form className="pref-form" onSubmit={savePreferences}>
          <small>Buyer WhatsApp & channel</small>
          <input
            aria-label="Buyer WhatsApp number"
            placeholder="+919876543210"
            value={prefPhone}
            disabled={prefBusy || !!i.archived}
            onChange={(e) => setPrefPhone(e.target.value)}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={prefConsent}
              disabled={prefBusy || !!i.archived}
              onChange={(e) => setPrefConsent(e.target.checked)}
            />
            WhatsApp recovery consent
          </label>
          <select
            aria-label="Preferred communication channel"
            value={prefChannel}
            disabled={prefBusy || !!i.archived}
            onChange={(e) => setPrefChannel(e.target.value)}
          >
            <option value="gmail">Gmail only</option>
            <option value="whatsapp">WhatsApp only</option>
            <option value="both">Both (Gmail + WhatsApp)</option>
          </select>
          <Notice bad>{prefErr}</Notice>
          <Button type="submit" disabled={prefBusy || !!i.archived}>
            Save preferences
          </Button>
        </form>
        <div className="rail-actions">
          <Button
            kind="primary"
            disabled={closed || !s?.active}
            onClick={() => mutate('/agent/run', { invoice_id: i.id })}
          >
            <Route size={14} /> Run AI analysis
          </Button>
          <Button
            disabled={closed}
            onClick={() => mutate('/invoices/' + i.id + '/' + (i.paused ? 'resume' : 'pause'))}
          >
            {i.paused ? <Play size={14} /> : <Pause size={14} />}{' '}
            {i.paused ? 'Resume reminders' : 'Pause reminders'}
          </Button>
          {hasAiErr && (
            <Button onClick={() => mutate(`/invoices/${i.id}/retry-ai`, {})}>
              <RefreshCw size={14} /> Retry failed processing
            </Button>
          )}
          <a className="btn" href={'/api/invoices/' + i.id + '/evidence'}>
            <Download size={14} /> Export evidence
          </a>
        </div>
        {!closed && i.overdue > 0 && (
          <details className="pref-form" style={{ marginTop: 12 }}>
            <summary>MSME delayed payment guidance ({i.overdue}d overdue)</summary>
            <p className="rail-note" style={{ marginTop: 6 }}>
              Under India&apos;s MSMED Act, 2006 (Sections 15–24), Micro and Small Enterprises with prior Udyam registration have a statutory 45-day maximum payment period (15 days without written agreement). DuesPilot does not file legal notices or guarantee statutory eligibility.
            </p>
            <div className="buttons" style={{ marginTop: 6 }}>
              <a className="textlink" href="https://odr.msme.gov.in" target="_blank" rel="noreferrer">
                MSME ODR Portal
              </a>
              <a className="textlink" href="https://samadhaan.msme.gov.in" target="_blank" rel="noreferrer">
                Samadhaan Status
              </a>
            </div>
          </details>
        )}
      </section>

      <section className="card rail-card">
        <h2>Owner reviews</h2>
        <Reviews i={i} paymentSettings={s?.payment} closed={closed} refresh={refresh} />
      </section>

      <section className="card rail-card">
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
    </aside>
  )
}

export function Detail() {
  const { id } = useParams(),
    nav = useNavigate(),
    { data: i, error, refresh } = useData('/invoices/' + id, true),
    { data: s, refresh: refreshSettings } = useData('/settings', true),
    { notify } = useApp(),
    [tab, setTab] = useState('conversation'),
    [menuOpen, setMenuOpen] = useState(false),
    [form, setForm] = useState(''),
    [confirmDoc, setConfirmDoc] = useState(null),
    [file, pick] = useState(null)

  useEffect(() => {
    setMenuOpen(false)
  }, [id])

  if (!i) return <Load error={error} refresh={refresh} />
  const closed = i.financial === 'Paid' || !!i.archived
  const eff = i.effective_recovery_mode || { effectiveMode: 'manual' }
  const totalNum = Number(i.total || 0)
  const settledNum = Math.max(0, totalNum - Number(i.outstanding || 0))
  const pct = totalNum > 0 ? Math.min(100, Math.round((settledNum / totalNum) * 100)) : 0

  const refreshAll = async () => {
    await Promise.all([refresh(), refreshSettings()])
  }
  const mutate = async (path, data = {}) => {
    try {
      const r = await api(path, 'POST', data)
      notify(r.summary || 'Invoice updated.')
    } finally {
      await refreshAll()
    }
  }

  return (
    <>
      <header className="workspace-header card">
        <div className="split header-top">
          <div>
            <div className="breadcrumb">
              <Link to="/app/invoices">
                <ArrowLeft size={14} /> Invoices
              </Link>
              <span>/</span>
              <span>{i.number}</span>
            </div>
            <h1>{i.number}</h1>
            <p className="header-sub">
              <strong>{i.buyer}</strong> · {i.email}
              {i.buyer_phone ? ` · WhatsApp ${i.buyer_phone}` : ''} · Issued {day(i.issued)} · Due {day(i.due)}
            </p>
          </div>
          <div className="buttons">
            <Button disabled={!!i.archived} onClick={() => setForm('edit')}>
              <Pencil size={15} /> Edit invoice
            </Button>
            {!closed && (
              <Button kind="primary" onClick={() => setForm('payment')}>
                <Plus size={15} /> Record payment
              </Button>
            )}
            {!closed && s?.payment?.authorized && s?.payment?.enabled && (
              <Button onClick={() => setTab('payments')}>
                <CreditCard size={15} /> Payment link
              </Button>
            )}
            <div className="overflow-wrap">
              <Button
                type="button"
                aria-expanded={menuOpen}
                aria-label="More actions"
                onClick={() => setMenuOpen(!menuOpen)}
              >
                <MoreHorizontal size={16} />
              </Button>
              {menuOpen && (
                <div className="overflow-menu" role="menu">
                  {!closed && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        mutate('/invoices/' + id + '/' + (i.paused ? 'resume' : 'pause'))
                      }}
                    >
                      {i.paused ? <Play size={14} /> : <Pause size={14} />}{' '}
                      {i.paused ? 'Resume reminders' : 'Pause reminders'}
                    </button>
                  )}
                  {(i.emails.length > 0 || i.approvals.some((d) => d.state === 'Pending')) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        setForm('clear-chat')
                      }}
                    >
                      <Trash2 size={14} /> Delete chat
                    </button>
                  )}
                  {!i.archived && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false)
                        setForm('archive')
                      }}
                    >
                      <Archive size={14} /> Archive invoice
                    </button>
                  )}
                  <button
                    type="button"
                    className="err-text"
                    onClick={() => {
                      setMenuOpen(false)
                      setForm('delete')
                    }}
                  >
                    <Trash2 size={14} /> Delete invoice
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="badge-strip">
          {i.is_test && <Badge>Razorpay Test Mode</Badge>}
          <Badge>{i.test_settled ? 'Paid (Test Mode)' : i.financial}</Badge>
          <Badge>{closed && Number(i.outstanding) === 0 ? 'Recovery completed' : i.recovery}</Badge>
          <Badge>
            {eff.effectiveMode === 'automatic'
              ? 'Automatic mode'
              : eff.reason === 'autopilot_paused'
                ? 'Autopilot paused'
                : eff.reason === 'invoice_override'
                  ? 'Manual override'
                  : 'Manual mode'}
          </Badge>
          {!closed && Number(i.outstanding) > 0 && i.overdue > 0 && (
            <Badge>{i.overdue} days overdue</Badge>
          )}
        </div>
      </header>

      <div className="metrics compact-metrics">
        {(i.is_test
          ? [
              ['Invoice total', i.total],
              ['Opening paid', i.opening_paid],
              ['Test verified', i.test_recovered],
              ['Test outstanding', i.outstanding],
            ]
          : [
              ['Invoice total', i.total],
              ['Opening paid', i.opening_paid],
              ['Verified payments', i.verified],
              ['Outstanding', i.outstanding],
            ]
        ).map(([t, v]) => (
          <div key={t}>
            <span>{t}</span>
            <strong>{inr(v)}</strong>
          </div>
        ))}
      </div>
      <div className="progress-strip">
        <div className="pay-progress">
          <div style={{ width: pct + '%' }} />
        </div>
        <small>
          {pct}% recovered
          {i.is_test ? ' (Test Mode ledger isolated from live business revenue)' : ''}
        </small>
      </div>

      <div className="detail-workspace">
        <div className="workspace-main">
          <nav className="tabbar" role="tablist" aria-label="Invoice sections">
            {[
              ['conversation', `Conversation (${i.emails.length})`],
              ['payments', `Payments (${i.payments.length})`],
              ['recovery', `Recovery (${i.agent_actions.length})`],
              ['documents', `Documents (${i.documents.length})`],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                className={tab === key ? 'active' : ''}
                onClick={() => setTab(key)}
              >
                {label}
              </button>
            ))}
          </nav>

          {tab === 'conversation' && (
            <section className="card tab-panel">
              <Conversation i={i} s={s} closed={closed} refresh={refreshAll} />
            </section>
          )}

          {tab === 'payments' && (
            <div className="tab-stack">
              <PaymentCollectionCard
                i={i}
                paymentSettings={s?.payment}
                closed={closed}
                mutate={mutate}
                notify={notify}
                refresh={refreshAll}
              />
              <section className="card">
                <div className="split">
                  <h2>Verified payment history</h2>
                  {!closed && (
                    <Button onClick={() => setForm('payment')}>
                      <Plus size={14} /> Record payment
                    </Button>
                  )}
                </div>
                {i.payments.length ? (
                  i.payments.map((p) => (
                    <div className="listrow" key={p.id}>
                      <span>
                        <strong>{inr(p.amount)}</strong> · {p.method}{' '}
                        <Badge>{p.payment_source || 'Manual'}</Badge>{' '}
                        {(p.is_test || p.provider_mode === 'test') && <Badge>Test Mode</Badge>}{' '}
                        {p.status && p.status !== 'Verified' && <Badge>{p.status}</Badge>}
                        <small>
                          {p.provider_payment_id ? `${p.provider_payment_id} · ` : ''}
                          {p.reference && p.reference !== p.provider_payment_id ? `${p.reference} · ` : ''}
                          {p.verification_source || 'Manual'} · {day(p.paid_on)}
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
                {i.payment_reconciliations?.length > 0 && (
                  <div className="reconcile-block">
                    <h3>Reconciliation & gateway events</h3>
                    {i.payment_reconciliations.map((r) => (
                      <div className="listrow" key={r.id}>
                        <span>
                          <strong>{r.event_kind}</strong> · {inr(r.amount)} <Badge>{r.status}</Badge>
                          <small>{r.summary}</small>
                        </span>
                        <small>{stamp(r.created_at)}</small>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'recovery' && (
            <section className="card tab-panel">
              <h2>Recovery audit & AI activity</h2>
              {i.agent_runs?.length > 0 && (
                <div className="run-list">
                  <h3>Processing runs</h3>
                  {i.agent_runs.map((r) => (
                    <div className="listrow" key={r.id}>
                      <span>
                        <strong>{r.trigger_name}</strong>{' '}
                        <Badge>
                          {r.processing_source === 'Deterministic'
                            ? 'Template processed'
                            : r.processing_source === 'Policy'
                              ? 'Policy filtered'
                              : 'AI analyzed'}
                        </Badge>{' '}
                        <Badge>{r.state}</Badge>
                        {r.model && <small> · {r.model}</small>}
                        <small>{r.summary || 'Run recorded'}</small>
                      </span>
                      <details className="tech-details">
                        <summary>Technical details</summary>
                        <small>
                          In: {r.input_tokens || 0} tokens · Out: {r.output_tokens || 0} tokens ·
                          Cached: {r.cached_tokens || 0}
                          {r.http_status ? ` · HTTP ${r.http_status} (${r.error_code})` : ''}
                        </small>
                      </details>
                    </div>
                  ))}
                </div>
              )}
              <ActivityList rows={i.agent_actions} />
            </section>
          )}

          {tab === 'documents' && (
            <section className="card tab-panel">
              <div className="split">
                <h2>Documents & evidence</h2>
                <a className="btn" href={'/api/invoices/' + id + '/evidence'}>
                  <Download size={15} /> Export evidence
                </a>
              </div>
              {i.documents.length ? (
                i.documents.map((d) => (
                  <div className="docrow" key={d.id}>
                    <FileText size={17} />
                    <span>
                      {d.name}
                      <small>{d.kind}</small>
                    </span>
                    {d.mime === 'application/pdf' && (
                      <a
                        href={'/api/invoices/' + id + '/documents/' + d.id + '?preview=1'}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Preview
                      </a>
                    )}
                    <a
                      aria-label={'Download ' + d.name}
                      href={'/api/invoices/' + id + '/documents/' + d.id}
                    >
                      <Download size={15} />
                    </a>
                    <button
                      type="button"
                      className="icon danger"
                      aria-label={'Delete ' + d.name}
                      onClick={() => setConfirmDoc(d)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                ))
              ) : (
                <Empty>No documents uploaded yet.</Empty>
              )}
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
                  <Upload size={15} /> Upload evidence
                </Button>
              </div>
            </section>
          )}
        </div>

        <RecoveryContextPanel i={i} s={s} closed={closed} mutate={mutate} refresh={refreshAll} />
      </div>

      {form === 'edit' && (
        <InvoiceForm existing={i} onSaved={refreshAll} onClose={() => setForm('')} />
      )}
      {form === 'payment' && (
        <PaymentForm invoice={i} onSaved={refreshAll} onClose={() => setForm('')} />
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
                await refreshAll()
              }}
            >
              <Trash2 size={15} /> Delete chat
            </Button>
          </div>
        </Modal>
      )}
      {confirmDoc && (
        <Modal title="Delete document?" onClose={() => setConfirmDoc(null)}>
          <p>
            Permanently remove “{confirmDoc.name}” ({confirmDoc.kind}) from invoice {i.number}?
          </p>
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
                await refreshAll()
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

function Thread({ id, s, onDeleted }) {
  const { data: i, error, refresh } = useData('/inbox/' + id, true),
    [confirmClear, setConfirmClear] = useState(false),
    { notify } = useApp()

  useEffect(() => {
    if (i?.id) {
      api('/inbox/' + i.id + '/read', 'POST', {}).catch(() => {})
    }
  }, [i?.id])

  if (!i) return <Load error={error} refresh={refresh} />
  const closed = i.financial === 'Paid' || !!i.archived
  const reviewCount =
    (i.followup_tasks?.filter((t) => t.state === 'Open')?.length || 0) +
    (i.agent_actions?.slice(0, 4)?.length || 0)
  return (
    <div className="thread">
      <div className="dp-thread-head">
        <div className="dp-thread-id">
          <span className="dp-thread-avatar" aria-hidden="true">
            {(i.buyer || 'B').slice(0, 1).toUpperCase()}
          </span>
          <div>
            <h2>{i.buyer}</h2>
            <div className="dp-thread-sub">
              <InvoiceLink id={i.id}>{i.number}</InvoiceLink>
              <span className={'dp-due-pill ' + (Number(i.outstanding || 0) > 0 ? 'due' : 'settled')}>
                {inr(i.outstanding)} due
              </span>
              {i.email && <span className="dp-sub-muted">{i.email}</span>}
              {i.buyer_phone && <span className="dp-sub-muted">{i.buyer_phone}</span>}
            </div>
          </div>
        </div>
        <div className="buttons">
          <Badge>{i.recovery}</Badge>
          <Badge>{i.effective_recovery_mode?.effectiveMode === 'automatic' ? 'Auto' : 'Manual'}</Badge>
          <details className="dp-overflow">
            <summary aria-label="Conversation actions">•••</summary>
            <Button kind="quiet danger" onClick={() => setConfirmClear(true)}>
              <Trash2 size={14} /> Delete chat
            </Button>
          </details>
        </div>
      </div>
      <Conversation i={i} s={s} closed={closed} refresh={refresh} />
      <details className="dp-thread-reviews">
        <summary>
          Reviews & recent actions {reviewCount > 0 ? <small>({reviewCount})</small> : null}
        </summary>
        <Reviews i={i} paymentSettings={s?.payment} closed={closed} refresh={refresh} />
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
    [query, search] = useState(''),
    [filter, set] = useState('All conversations'),
    [channelTab, setChannelTab] = useState('all'),
    [params, setParams] = useSearchParams(),
    [confirmClearAll, setConfirmClearAll] = useState(false),
    { notify } = useApp()
  if (!rows) return <Load error={error} refresh={refresh} />
  const filtered = rows.filter((i) => {
    const channelOk =
      channelTab === 'all' ||
      (channelTab === 'Gmail' && (i.gmail_count > 0 || i.latest?.transport === 'Gmail')) ||
      (channelTab === 'WhatsApp' && (i.whatsapp_count > 0 || i.latest?.transport === 'WhatsApp' || i.preferred_channel === 'whatsapp'))
    const statusOk =
      filter === 'All conversations' ||
      (filter === 'Unread' && i.unread_count > 0) ||
      (filter === 'Awaiting approval' && i.pending > 0) ||
      (filter === 'Automatically handled' && i.auto_handled_count > 0) ||
      (filter === 'Owner review required' && (i.disputed || i.clarify || i.verifying || i.payment_review)) ||
      (filter === 'Processing error' && i.processing_error_count > 0)
    return channelOk && statusOk && [i.buyer,i.number,i.latest?.body].join(' ').toLowerCase().includes(query.toLowerCase())
  })
  const selected = filtered.find((i) => String(i.id) === params.get('invoice')) || filtered[0]

  return (
    <>
      <PageHead
        eyebrow="Communications"
        title="Inbox"
        action={
          <div className="buttons">
            <Badge>{s?.recovery_mode === 'automatic' ? 'Automatic mode' : 'Manual approval'}</Badge>
            {rows.length > 0 && (
              <details className="dp-overflow"><summary aria-label="Inbox actions">•••</summary><Button kind="quiet danger" onClick={() => setConfirmClearAll(true)}>
                <Trash2 size={15} /> Clear all chats
              </Button></details>
            )}
            <Button
              disabled={s?.transport !== 'Gmail'}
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
          : 'Email not connected'}
        {' · WhatsApp '}
        {s?.whatsapp?.connected
          ? `Connected (${s.whatsapp.phoneNumber || 'Active'})`
          : 'Disconnected'}
      </PageHead>
      <Notice bad>{s?.sync?.error}</Notice>
      <div className={'inboxgrid ' + (params.has('invoice') ? 'show-thread' : 'show-list')}>
        <button className="mobile-thread-back" onClick={() => setParams({})}>
          <ArrowLeft size={15} />
          Conversations
        </button>
        <section className="threadlist">
          <div className="dp-threadlist-controls">
            <label className="search dp-inbox-search">
              <Search size={15} />
              <input
                aria-label="Search conversations"
                placeholder="Search buyer or invoice…"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="channel-tabs dp-seg" role="group" aria-label="Filter inbox channel">
              {['all', 'Gmail', 'WhatsApp'].map((ch) => (
                <button
                  key={ch}
                  type="button"
                  className={channelTab === ch ? 'active' : ''}
                  onClick={() => setChannelTab(ch)}
                >
                  {ch === 'all' ? 'All' : ch}
                </button>
              ))}
            </div>
            <label className="dp-inbox-status">
              <span>Status</span>
              <select aria-label="Conversations" value={filter} onChange={(e) => set(e.target.value)}>
                {[
                  'All conversations',
                  'Unread',
                  'Awaiting approval',
                  'Automatically handled',
                  'Owner review required',
                  'Processing error',
                ].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="dp-threadlist-items">
            {filtered.length ? (
              filtered.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  className={'dp-thread-item ' + (selected?.id === i.id ? 'selected' : '')}
                  onClick={() => setParams({ invoice: String(i.id) })}
                >
                  <div className="dp-thread-row-top">
                    <strong className="dp-thread-buyer">
                      {i.buyer}
                      {i.unread_count > 0 && <span className="unread-dot">{i.unread_count}</span>}
                    </strong>
                    <span className="dp-thread-amt">{inr(i.outstanding)}</span>
                  </div>
                  <div className="dp-thread-row-meta">
                    <span className="dp-ch-chip">
                      {i.latest?.transport === 'WhatsApp' ? (
                        <MessageCircle size={11} />
                      ) : (
                        <Mail size={11} />
                      )}
                      {i.number} · {i.latest?.transport || i.preferred_channel || 'Gmail'}
                      {i.latest?.transport === 'WhatsApp' && i.latest?.provider_status
                        ? ` (${i.latest.provider_status})`
                        : ''}
                    </span>
                    <span className="dp-thread-mode">
                      {i.effective_mode === 'automatic' ? 'Auto' : 'Manual'} ·{' '}
                      {stamp(i.latest?.created_at || i.created_at)}
                    </span>
                  </div>
                  <p className="dp-thread-preview">
                    {i.latest?.normalized_body || i.latest?.body || 'Email awaiting approval'}
                  </p>
                </button>
              ))
            ) : (
              <Empty>No matching conversations.</Empty>
            )}
          </div>
        </section>
        {selected ? (
          <Thread
            key={selected.id}
            id={selected.id}
            s={s}
            onDeleted={async () => {
              setParams({})
              await refresh()
            }}
          />
        ) : (
          <div className="dp-inbox-empty">
            <Empty>Your invoice conversations appear here.</Empty>
          </div>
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
                notify(
                  `Cleared ${res.cleared} ${res.cleared === 1 ? 'conversation' : 'conversations'}.`,
                )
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

function PaymentCollectionCard({ i, paymentSettings, closed, mutate, notify, refresh }) {
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  const [payErr, setPayErr] = useState('')
  const [confirmReclassify, setConfirmReclassify] = useState(false)
  const totalNum = Number(i.total || 0)
  const settledNum = Math.max(0, totalNum - Number(i.outstanding || 0))
  const pct = totalNum > 0 ? Math.min(100, Math.round((settledNum / totalNum) * 100)) : 0
  const activeLink = (i.payment_links || []).find((l) =>
    ['created', 'partially_paid'].includes(l.status),
  )
  const latestRzpPay = (i.payments || []).find((p) => p.payment_source === 'Razorpay')
  const modeMismatch =
    Boolean(paymentSettings?.authorized && paymentSettings?.enabled && !closed) &&
    ((paymentSettings.mode === 'test' && !i.is_test) || (paymentSettings.mode === 'live' && i.is_test))
  const canSafeReclassifyToTest =
    paymentSettings?.mode === 'test' &&
    !i.is_test &&
    Number(i.verified || 0) === 0 &&
    !(i.payment_links || []).some(
      (l) => l.provider_mode === 'live' && (Number(l.amount_paid_paise || 0) > 0 || l.status === 'paid'),
    )

  async function runAction(path, data = {}, msg) {
    setBusy(true)
    setPayErr('')
    try {
      const r = await api(path, 'POST', data)
      await refresh()
      notify(msg || (r.reused ? 'Active Razorpay payment link loaded.' : 'Payment link ready.'))
    } catch (e) {
      setPayErr(e.message || 'Payment action failed.')
      notify(e.message || 'Payment action failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card">
      <div className="split">
        <h2>
          <CreditCard size={18} /> Online payment collection
        </h2>
        <div className="buttons">
          {(paymentSettings?.mode === 'test' || i.is_test) && (
            <Badge>Razorpay Test Mode</Badge>
          )}
          <Badge>{paymentSettings?.authorized ? paymentSettings.status : 'Not connected'}</Badge>
        </div>
      </div>
      <div className="pay-progress-wrap">
        <div className="split">
          <small>
            {i.is_test ? 'Test recovered ' : 'Recovered '}
            {inr(settledNum)} of {inr(i.total)} ({pct}%)
          </small>
          <small>
            {i.is_test ? 'Outstanding test balance: ' : 'Remaining: '}
            {inr(i.outstanding)}
          </small>
        </div>
        <div className="pay-progress">
          <div style={{ width: pct + '%' }} />
        </div>
        {Number(i.refunded || 0) > 0 && (
          <small className="err-text">Refunded / reversed total: {inr(i.refunded)}</small>
        )}
      </div>

      {paymentSettings?.authorized && (
        <div className="factgrid">
          <div>
            <small>Gateway mode</small>
            {paymentSettings.mode === 'test' ? 'Razorpay Test Mode' : 'Razorpay Live Mode'}
          </div>
          <div>
            <small>Invoice classification</small>
            {i.is_test ? 'Test Mode Invoice' : 'Live Business Invoice'}
          </div>
          <div>
            <small>API connection</small>
            {paymentSettings.connected ? 'Connected' : paymentSettings.status}
          </div>
          <div>
            <small>Verification method</small>
            {latestRzpPay?.verification_source || paymentSettings.verificationMethod || 'API Polling'}
          </div>
          <div>
            <small>Latest payment ID</small>
            {latestRzpPay?.provider_payment_id || 'Awaiting payment'}
          </div>
          <div>
            <small>Webhook status</small>
            {paymentSettings.webhookStatus || 'Not configured'}
          </div>
          <div>
            <small>Last payment sync (UTC)</small>
            {paymentSettings.lastReconciledAt || 'Pending'}
          </div>
          <div>
            <small>Next scheduled sync (UTC)</small>
            {paymentSettings.nextPollAt || 'Pending'}
          </div>
        </div>
      )}
      {modeMismatch && (
        <Notice bad>
          <div>
            <strong>Environment mismatch:</strong>{' '}
            {paymentSettings.mode === 'test' && !i.is_test
              ? `This invoice (${i.number}) is classified as a live business invoice, while Razorpay is configured in Test Mode. Create a Test Mode copy or reclassify it if it was created only for testing.`
              : `This invoice (${i.number}) is classified as a Test Mode invoice, while Razorpay is configured in Live Mode.`}
          </div>
          <div className="buttons" style={{ marginTop: 8 }}>
            {paymentSettings.mode === 'test' && !i.is_test && (
              <>
                <Button
                  type="button"
                  kind="primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    setPayErr('')
                    try {
                      const res = await api('/invoices/' + i.id + '/test-copy', 'POST', {
                        confirmed: true,
                      })
                      notify(`Created isolated Test Mode copy (${res.invoice?.number || 'Test copy'}).`)
                      if (res.id) nav('/app/invoices/' + res.id)
                      else await refresh()
                    } catch (e) {
                      setPayErr(e.message)
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Create Test Mode Copy
                </Button>
                {canSafeReclassifyToTest &&
                  (!confirmReclassify ? (
                    <Button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmReclassify(true)}
                    >
                      Mark as Test Mode Invoice
                    </Button>
                  ) : (
                    <>
                      <Button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true)
                          setPayErr('')
                          try {
                            await api('/invoices/' + i.id + '/environment', 'POST', {
                              is_test: true,
                              confirmed: true,
                              reason: 'Confirmed by owner in Online payment collection panel.',
                            })
                            setConfirmReclassify(false)
                            await refresh()
                            notify(`Invoice ${i.number} reclassified as a Test Mode invoice.`)
                          } catch (e) {
                            setPayErr(e.message)
                          } finally {
                            setBusy(false)
                          }
                        }}
                      >
                        Confirm Test Mode Classification
                      </Button>
                      <Button
                        type="button"
                        kind="quiet"
                        disabled={busy}
                        onClick={() => setConfirmReclassify(false)}
                      >
                        Cancel
                      </Button>
                    </>
                  ))}
              </>
            )}
            <Link className="btn quiet" to="/app/settings?category=integrations">
              Razorpay Settings
            </Link>
          </div>
        </Notice>
      )}
      <Notice bad>{payErr || paymentSettings?.lastError}</Notice>

      {paymentSettings?.authorized &&
        paymentSettings.pollingEnabled &&
        paymentSettings.pollingWorkerRunning && (
          <div className="poll-banner">
            Automatic payment verification is active through Razorpay API polling. Webhooks are not
            required for local development.
          </div>
        )}

      {!paymentSettings?.authorized ? (
        <p>Payment gateway not connected for this workspace.</p>
      ) : closed ? (
        <p>
          {i.is_test
            ? 'Test invoice settled in Razorpay Test Mode — no real funds were collected and recovery is closed.'
            : 'Invoice closed — no further online payment link is needed.'}
        </p>
      ) : !paymentSettings?.enabled ? (
        <p>
          Razorpay online collection is not configured yet. Configure credentials in{' '}
          <Link to="/app/settings">Workspace Settings</Link>.
        </p>
      ) : (
        <div className="pay-box">
          {activeLink ? (
            <>
              <div className="split">
                <span>
                  <strong>Active Razorpay Link</strong> · {activeLink.provider_payment_link_id}{' '}
                  {Boolean(activeLink.is_tranche) && <Badge>Installment tranche</Badge>}
                </span>
                <Badge>{activeLink.status}</Badge>
              </div>
              {(Boolean(activeLink.is_test) || activeLink.provider_mode === 'test' || i.is_test) && (
                <div className="poll-banner">
                  Razorpay Test Mode — No real money will be deducted.
                </div>
              )}
              <div className="copyline">
                <span>
                  <small>
                    Remaining link balance:{' '}
                    {inr((Number(activeLink.amount_paise) - Number(activeLink.amount_paid_paise || 0)) / 100)}
                    {Boolean(activeLink.is_tranche) ? ` (of ${inr(i.outstanding)} invoice balance · gateway cap)` : ''}
                    {activeLink.expires_at ? ` · Expires ${stamp(activeLink.expires_at)}` : ''}
                  </small>
                  <code>{activeLink.short_url}</code>
                </span>
              </div>
              <div className="buttons">
                <Button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    await navigator.clipboard.writeText(activeLink.short_url)
                    notify('Razorpay link copied to clipboard.')
                  }}
                >
                  <Copy size={14} /> Copy Payment Link
                </Button>
                <a
                  className="btn"
                  href={activeLink.short_url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={14} /> Open Payment Link
                </a>
                <Button
                  type="button"
                  kind="primary"
                  disabled={busy || !!i.pending || i.paused}
                  onClick={() =>
                    runAction(
                      '/invoices/' + i.id + '/payment-link/share',
                      {},
                      'Payment link draft prepared in timeline for your approval.',
                    )
                  }
                >
                  <Mail size={14} /> Prepare Payment Email
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      '/invoices/' + i.id + '/payments/sync',
                      {},
                      'Synced payment status with Razorpay.',
                    )
                  }
                >
                  <RefreshCw size={14} /> Sync Payment Status
                </Button>
                {activeLink.status === 'created' && (
                  <Button
                    type="button"
                    kind="quiet danger"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        '/invoices/' + i.id + '/payment-link/cancel',
                        { linkId: activeLink.id },
                        'Payment link cancelled.',
                      )
                    }
                  >
                    <XCircle size={14} /> Cancel Link
                  </Button>
                )}
              </div>
            </>
          ) : (
            <div className="buttons">
              <Button
                type="button"
                kind="primary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    '/invoices/' + i.id + '/payment-link',
                    {},
                    'Razorpay payment link generated.',
                  )
                }
              >
                <CreditCard size={15} /> Generate Payment Link
              </Button>
              <Button
                type="button"
                disabled={busy || !i.payment_links?.length}
                onClick={() =>
                  runAction(
                    '/invoices/' + i.id + '/payments/sync',
                    {},
                    'Synced payment history with Razorpay.',
                  )
                }
              >
                <RefreshCw size={14} /> Sync Payment Status
              </Button>
              {paymentSettings?.lastError && (
                <Button
                  type="button"
                  kind="quiet"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      '/invoices/' + i.id + '/payment-links/retry',
                      {},
                      'Retried Razorpay payment sync.',
                    )
                  }
                >
                  <RefreshCw size={14} /> Retry Failed Operation
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
