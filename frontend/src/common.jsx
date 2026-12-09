import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import { Link } from 'react-router-dom'
import { LoaderCircle, X, Inbox, ArrowUpRight } from 'lucide-react'
let token = ''
let workspaceZone='Asia/Kolkata'
export async function api(path, method = 'GET', data) {
  const form = data instanceof FormData
  const r = await fetch('/api' + path, {
    method,
    headers: {
      ...(form ? {} : { 'Content-Type': 'application/json' }),
      ...(method === 'GET' ? {} : { 'X-CSRF-Token': token }),
    },
    body: data === undefined ? undefined : form ? data : JSON.stringify(data),
  })
  const result = await r
    .json()
    .catch(() => ({ error: 'The API is unavailable. Start the backend and check the database.' }))
  if (!r.ok || result.error) throw Error(result.error || 'Request failed.')
  if(result.user?.timezone)workspaceZone=result.user.timezone
  if(path==='/workforce'&&result.settings?.timezone)workspaceZone=result.settings.timezone
  if (result.csrf) token = result.csrf
  return result
}
export const AppContext = createContext(null)
export const useApp = () => useContext(AppContext)
export const inr = (v) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: Number(v) % 1 ? 2 : 0,
  }).format(Number(v || 0))
export const day = (s) =>
  s
    ? new Date(s.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'
export const friendly=v=>({agent_error:'AI request failed',invoice_edited:'Invoice updated',task_assignment:'Task assigned',NeedsReview:'Needs review'}[v]||String(v||'').replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()))
export const localStamp=s=>s?day(s)+' · '+new Date(s.replace(' ','T')).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit',hour12:true}):'—'
const utcDate=s=>new Date(s.replace(' ','T')+(/Z$|[+-]\d\d:\d\d$/.test(s)?'':'Z'))
export const workspaceDay=s=>s?utcDate(s).toLocaleDateString('en-CA',{timeZone:workspaceZone}):''
export const stamp = (s,zone=workspaceZone) =>
  s
    ? utcDate(s).toLocaleString('en-IN', {
        timeZone: zone,year:'numeric',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '—'
export const localDate = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
export function useData(path, poll = false) {
  const app = useApp(),
    refreshVersion = app?.refreshVersion || 0
  const [data, set] = useState(null),
    [error, err] = useState(''),
    nonce = useRef(0)
  const refresh = useCallback(async () => {
    if(!path)return
    const n = ++nonce.current
    try {
      const v = await api(path)
      if (n === nonce.current) {
        set(v)
        err('')
      }
    } catch (e) {
      if (n === nonce.current) err(e.message)
    }
  }, [path])
  useEffect(() => {
    set(null)
    err('')
    refresh()
    const id = path && poll
      ? setInterval(() => {
          if (!document.hidden) refresh()
        }, 15000)
      : null
    return () => {
      nonce.current++
      clearInterval(id)
    }
  }, [refresh, poll, refreshVersion])
  return { data, error, refresh }
}
export function Brand() {
  return (
    <Link className="brand" to="/" aria-label="DuesPilot AI home">
      <img src="/mark.svg" alt="" />
      <span>
        DuesPilot <b>AI</b>
      </span>
    </Link>
  )
}
export function Empty({ children }) {
  return (
    <div className="empty">
      <Inbox size={22} />
      <span>{children}</span>
    </div>
  )
}
export function Notice({ children, bad = false }) {
  return children ? (
    <div className={'notice ' + (bad ? 'bad' : '')} role={bad ? 'alert' : 'status'}>
      {children}
    </div>
  ) : null
}
export function Load({ error, refresh }) {
  return error ? (
    <div>
      <Notice bad>{error}</Notice>
      <button onClick={refresh}>Try again</button>
    </div>
  ) : (
    <div className="loading" role="status">
      <LoaderCircle className="spin" size={18} /> Loading workspace…
    </div>
  )
}
export function Button({ children, onClick, kind = '', ...props }) {
  const [busy, set] = useState(false),
    { notify } = useApp()
  return (
    <button
      type="button"
      className={'btn ' + kind}
      {...props}
      disabled={props.disabled || busy}
      onClick={async (e) => {
        if (!onClick) return
        set(true)
        try {
          await onClick(e)
        } catch (ex) {
          notify(ex.message, true)
        } finally {
          set(false)
        }
      }}
    >
      {busy ? <LoaderCircle size={16} className="spin" /> : null}
      {children}
    </button>
  )
}
export function Modal({ title, onClose, className = '', children }) {
  const ref = useRef(null),
    close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const el = ref.current,
      prev = document.activeElement
    el.showModal()
    document.body.classList.add('locked')
    return () => {
      el.close()
      document.body.classList.remove('locked')
      prev?.focus?.()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close.current()
      }}
    >
      <div className="modalhead">
        <h2>{title}</h2>
        <button type="button" aria-label="Close dialog" className="icon" onClick={onClose}>
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Field({ label, children, ...props }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children || <input {...props} />}
    </label>
  )
}
export function Badge({ children }) {
  return (
    <span
      className={
        'badge ' +
        (/Overdue|Disputed|Missed|Uncertain/.test(children)
          ? 'rose'
          : /Pending|Awaiting|Verification|Partially|promised/i.test(children)
            ? 'amber'
            : /Paid|Closed|Active/i.test(children)
              ? 'mint'
              : 'neutral')
      }
    >
      {children}
    </span>
  )
}
export function InvoiceLink({ id, children }) {
  return (
    <Link className="textlink" to={'/app/invoices/' + id}>
      {children}
      <ArrowUpRight size={14} />
    </Link>
  )
}
export function PageHead({ eyebrow, title, children, action }) {
  return (
    <header className="pagehead">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </header>
  )
}
