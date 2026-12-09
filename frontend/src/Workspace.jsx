import React, { useState } from 'react'
import { Link, useLocation, Outlet, useNavigate } from 'react-router-dom'
import {
  Users,
  Layers,
  LayoutDashboard,
  FileText,
  Inbox,
  ChevronDown,
  Settings as Gear,
  LogOut,
  Plus,
  Route,
  Play,
  Pause,
  ArrowUpRight,
  Clock3,
  Wallet,
  ClipboardCheck,
  Activity,
  Search,
  ChevronRight,
  MailCheck,
  PanelLeft,
  Trash2,
  Bot,
  ListChecks,
  MapPin,
  Bell,
  Zap,
  TrendingUp,
  FileBarChart2,
  Send,
  Menu,
  X,
} from 'lucide-react'
import {
  Brand,
  useApp,
  api,
  useData,
  Load,
  Empty,
  Button,
  Modal,
  PageHead,
  inr,
  day,
  stamp,
  Badge,
  InvoiceLink,
  Notice,
} from './common'
import { InvoiceForm } from './Entry'

const modules=[
 [LayoutDashboard,'Overview',['overview']],
 [FileText,'Receivables',['invoices','inbox','recovery']],
 [Users,'Workforce',['workforce/workers','workforce/tasks','workforce/attendance','workforce/payroll','workforce/notifications']],
 [Bot,'AI Copilot',['copilot']],
 [TrendingUp,'Business Insights',['cash-flow','reports','impact','activity']],
 [Gear,'Settings',['settings','settings/integrations','settings/automation','settings/attendance','settings/owner','settings/reports','settings/account']]
]
const titles={'cash-flow':'Cash Flow',settings:'General','settings/owner':'Owner Access'}
export function Layout(){
 const {user,notify,setAuthUser,setRefreshVersion}=useApp(),location=useLocation(),nav=useNavigate(),[visible,setVisible]=useState(false),[demoBusy,setDemoBusy]=useState(false)
 const path=location.pathname.replace(/^\/app\//,'').replace(/\/$/,'')
 const current=path.startsWith('invoices/')?'invoices':path==='business'?'copilot':path==='workforce'?'workforce/workers':path
 const active=modules.find(m=>m[2].includes(current))||modules[0]
 const title=p=>titles[p]||p.split('/').pop().replace(/^./,c=>c.toUpperCase())
 const drawer=React.useRef()
 React.useEffect(()=>{setVisible(false);drawer.current?.close()},[location])
 const links=<><Brand/><div className="dp-workspace"><b>{user.business.slice(0,1)}</b><strong>{user.business}</strong></div><nav className="dp-nav" aria-label="Workspace navigation">{modules.map(([Icon,name,paths])=><Link key={name} to={'/app/'+paths[0]} aria-current={name===active[1]?'page':undefined}><Icon size={19}/>{name}</Link>)}</nav><Link className="dp-account" to="/app/settings/account"><b>{user.name.slice(0,1)}</b><span>{user.name}<small>Account</small></span><ChevronRight size={16}/></Link></>
 async function demoAction(path) {
  if (demoBusy) return
  setDemoBusy(true)
  try {
   const r=await api(path,'POST',{})
   if (path === '/demo/reset') {
    if (!r?.user?.demo) throw new Error('Demo reset authorization was not confirmed.')
    setAuthUser(r.user)
    setRefreshVersion((version) => version + 1)
    notify(r.summary||'Demo workspace reset.')
    nav('/app/overview',{replace:true})
   } else {
    setRefreshVersion((version) => version + 1)
    notify(r.summary||'Demo state updated.')
   }
  } catch(e){notify(e.message,true)}
  finally { setDemoBusy(false) }
 }
 async function exitDemo() {
  if (demoBusy) return
  setDemoBusy(true)
  try {
   const exit=await api('/demo/exit','POST',{})
   if (!exit?.ok || exit.demoMode) throw new Error('Demo exit was not confirmed.')
   const r=await api('/auth/me')
   if (r.user?.demo) throw new Error('Demo session is still active.')
   const nextUser=r.user || null
   // Leave the protected tree before clearing an anonymous user. This avoids a
   // transient /login redirect winning over the intentional landing navigation.
   nav(nextUser ? '/app/overview' : '/', {replace:true})
   setRefreshVersion((version) => version + 1)
   setAuthUser(nextUser)
  }
  catch(e){notify(e.message,true)}
  finally { setDemoBusy(false) }
 }
 return <div className="dp-shell"><aside className="dp-rail">{links}</aside>
 <dialog className="dp-drawer" ref={drawer} onClose={()=>setVisible(false)} aria-label="Workspace menu">{visible&&<><button className="icon dp-dismiss" aria-label="Close navigation" onClick={()=>drawer.current.close()}><X size={20}/></button>{links}</>}</dialog>
 <main className="dp-main"><header className="dp-bar"><button className="icon dp-menu" aria-label="Open navigation" aria-expanded={visible} onClick={()=>{setVisible(true);drawer.current.showModal()}}><Menu size={21}/></button><span>{active[1]}</span>{active[2].length>1&&<><ChevronRight size={14}/><strong>{title(current)}</strong></>}{path.startsWith('invoices/')&&<><ChevronRight size={14}/>Details</>}<Link to="/app/copilot" className="dp-ask"><Bot size={17}/>Ask Copilot</Link></header>
 <div className="appbody dp-content">{user.demo&&<div className="demo-banner" role="status" aria-busy={demoBusy}><span>Demo Mode — Sample data. No real messages or payments.</span><div className="buttons"><button className="btn quiet" type="button" disabled={demoBusy} onClick={()=>demoAction('/demo/workflow')}>Run Demo Workflow</button><button className="btn quiet" type="button" disabled={demoBusy} onClick={()=>demoAction('/demo/reply')}>Simulate Buyer Reply</button><button className="btn quiet" type="button" disabled={demoBusy} onClick={()=>demoAction('/demo/reset')}>Reset Demo</button><button className="btn quiet danger" type="button" disabled={demoBusy} onClick={exitDemo}>Exit Demo</button></div></div>}{active[2].length>1&&<nav className="dp-tabs" aria-label={active[1]+' sections'}>{active[2].map(p=><Link key={p} aria-current={current===p?'page':undefined} to={'/app/'+p}>{title(p)}</Link>)}</nav>}<Outlet/></div></main></div>
}
const fmtPaise = (p) => {
  const n = BigInt(p || 0)
  return '₹' + (n / 100n).toLocaleString('en-IN') + (n % 100n ? '.' + String(n % 100n).padStart(2, '0') : '')
}

function Add({ open }) {
  return (
    <Button kind="primary" onClick={open}>
      <Plus size={17} />
      Add Invoice
    </Button>
  )
}
export function ActivityList({ rows }) {
  return rows.length ? (
    <div className="activity">
      {rows.slice(0, 12).map((r, idx) => (
        <div key={r.uid || r.id || idx}>
          <i>
            <Activity size={15} />
          </i>
          <section>
            <p>{r.detail || r.summary}</p>
            <small>
              {r.module ? <Badge>{r.module}</Badge> : null}{' '}
              {r.number ? <InvoiceLink id={r.invoice_id}>{r.number}</InvoiceLink> : r.related || ''}{' '}
              {stamp(r.created_at)}
            </small>
          </section>
        </div>
      ))}
    </div>
  ) : (
    <Empty>Agent actions will appear here.</Empty>
  )
}
export function Overview() {
  const { user, notify } = useApp(),
    { data: d, error, refresh } = useData('/dashboard/summary', true),
    { data: ops, refresh: refreshOps } = useData('/operations', true),
    { data: wf, refresh: refreshWf } = useData('/workforce', true),
    [add, setAdd] = useState(false),
    nav = useNavigate()
  if (!d) return <Load error={error} refresh={refresh} />
  const s = d.settings
  async function act(path) {
    const r = await api(path, 'POST', {})
    notify(r.summary || 'Assistant updated.')
    await Promise.all([refresh(), refreshOps(), refreshWf()])
  }
  async function generateReportNow() {
    try {
      const r = await api('/operations/report/generate', 'POST', { key: crypto.randomUUID() })
      notify(r.summary || 'Report generated.')
      nav('/app/reports')
    } catch (ex) {
      notify(ex.message, true)
    }
  }

  const tasks = ops?.tasks || []
  const nowStr = ops?.now || ''
  const isTaskOpen = (t) => !['Completed', 'Cancelled'].includes(t.state)
  const taskCounts = {
    open: tasks.filter(isTaskOpen).length,
    inProgress: tasks.filter((t) => t.state === 'In Progress').length,
    submitted: tasks.filter((t) => t.state === 'Submitted').length,
    completed: tasks.filter((t) => t.state === 'Completed').length,
    overdue: tasks.filter((t) => isTaskOpen(t) && nowStr && t.deadline < nowStr).length,
  }
  const cash = ops?.cash || {}
  const attention=[...d.actions.map(t=>[t.kind==='Approval'?'Review draft':t.kind,t.buyer+' · '+t.number,'invoices/'+t.invoice_id]),...tasks.filter(t=>t.state==='Submitted'||isTaskOpen(t)&&t.deadline<nowStr).map(t=>[t.state==='Submitted'?'Review submission':'Overdue task',t.title+' · '+t.name,'workforce/tasks']),...(ops?.incomingReview||[]).map(r=>['Review message',stamp(r.created_at),'activity'])]
 if(cash.projected?.startsWith('-'))attention.unshift(['Projected shortfall',inr(-Number(cash.projected)),'cash-flow'])
 const recentFeed=(ops?.unifiedActivity?.length?ops.unifiedActivity:d.activity).slice(0,5)
 return (<><PageHead title={'Welcome, '+user.name.split(' ')[0]} action={<Link className="btn primary" to="/app/recovery"><Route size={16}/>Review recovery</Link>}/>
 <div className="dp-kpis">{[[Wallet,'Outstanding payments',inr(d.totals.outstanding),'invoices'],[Layers,'Pending payroll',wf?wf.metrics.payrollGenerated?fmtPaise(wf.metrics.pending):'Not generated':'—','workforce/payroll'],[Users,'Active workers',wf?.metrics.active??'—','workforce/workers'],[ListChecks,'Open tasks',ops?taskCounts.open:'—','workforce/tasks']].map(([Icon,l,v,p])=><Link to={'/app/'+p} key={l}><span><Icon size={17}/>{l}</span><strong>{v}</strong></Link>)}</div>
 <div className="dp-strip"><span>Overdue <b>{inr(d.totals.overdue)}</b></span><span>Verified live collections <b>{inr(d.totals.recovered)}</b></span><span>Test Mode collections <b>{inr(d.totals.test_recovered)}</b></span><span>Paid <b>{d.totals.paid_count}</b> · Partial <b>{d.totals.partial_count}</b> · Unpaid <b>{d.totals.unpaid_count}</b></span><span>Razorpay <b>{inr(d.totals.razorpay_recovered || 0)}</b></span><span>Manual <b>{inr(d.totals.manual_recovered || 0)}</b></span><span>Active links <b>{d.totals.pending_links_count || 0}</b></span></div>
 <div className="dp-columns"><section className="card"><h2>Needs attention <small>{attention.length}</small></h2>{!attention.length&&<Empty>No items need review.</Empty>}{attention.slice(0,5).map(([t,detail,p],i)=><Link className="listrow" key={i} to={'/app/'+p}><span><strong>{t}</strong><small>{detail}</small></span><ChevronRight size={16}/></Link>)}{attention.length>5&&<details><summary>View remaining items</summary>{attention.slice(5).map(([t,detail,p],i)=><Link className="listrow" key={i} to={'/app/'+p}>{t} · {detail}</Link>)}</details>}</section>
 <section className="card"><div className="split"><h2>Automation</h2><Link className="textlink" to="/app/settings/automation">Manage</Link></div>
 <div className="dp-status">{[[ 'Recovery',s.active?s.autopilot_paused?'Paused':s.recovery_mode==='automatic'?'Automatic':'Manual approval':'Paused'],['Workforce',wf?wf.settings.paused?'Paused':wf.settings.autopilot?'Automatic':'Manual':'—'],['WhatsApp',wf?wf.whatsapp?.connected?'Connected':'Disconnected':'—'],['Gmail',s.transport],['Gemini',s.ai?'Connected':'Disconnected']].map(([k,v])=><div className="listrow" key={k}>{k}<Badge>{v}</Badge></div>)}
 </div><div className="buttons"><Button disabled={!s.active} onClick={()=>act('/agent/run')}><Play size={15}/>Run AI agent</Button><Button onClick={()=>act('/agent/'+(s.active?'pause':'resume'))}>{s.active?'Pause':'Resume'}</Button></div></section></div>
 <section className="card"><h2>Quick actions</h2><div className="quick-actions-row">
        <Button onClick={() => setAdd(true)}>
          <Plus size={14} /> Add Invoice
        </Button>
        <Button onClick={() => nav('/app/workforce/workers?create=worker')}>
          <Users size={14} /> Add worker
        </Button>
        <Button onClick={() => nav('/app/workforce/tasks?create=task')}>
          <ListChecks size={14} /> Assign task
        </Button>
        <Button onClick={() => nav('/app/workforce/notifications?create=compose')}>
          <Send size={14} /> Send notification
        </Button>
        <Button onClick={() => nav('/app/copilot')}>
          <Bot size={14} /> Ask AI Copilot
        </Button>
        <Button onClick={generateReportNow}>
          <FileBarChart2 size={14} /> Generate report
        </Button>
      </div>

      </section>
 <div className="dp-columns"><section className="card"><h2>Upcoming commitments</h2>{d.commitments.slice(0,5).map(c=><div className="listrow" key={c.id}><span><InvoiceLink id={c.invoice_id}>{c.buyer}</InvoiceLink><small>{day(c.promised_on)}</small></span><strong>{inr(c.amount)}</strong></div>)}{!d.commitments.length&&<Empty>No upcoming payment promises.</Empty>}</section>
       <section className="card">
        <div className="split">
          <h2>Recent agent activity</h2>
          <Link to="/app/activity" className="textlink">
            Full activity log <ArrowUpRight size={14} />
          </Link>
        </div>
        <ActivityList rows={recentFeed} />
      </section>

      </div>{add && (
        <InvoiceForm
          onClose={() => setAdd(false)}
          onSaved={(id) => (id ? nav('/app/invoices/' + id) : refresh())}
        />
      )}
    </>
  )
}

export function RecoveryPage() {
  const { notify } = useApp(),
    { data: sum, error, refresh } = useData('/dashboard/summary', true),
    { data: invs, refresh: refreshInvs } = useData('/invoices', true),
    [busy, setBusy] = useState(false)
  if (!sum) return <Load error={error} refresh={refresh} />
  const s = sum.settings || {}
  const pendingDrafts = sum.pendingApprovals || []
  const queue = (invs || [])
    .filter((i) => !i.archived && Number(i.outstanding) > 0)
    .sort((a, b) => b.priority - a.priority)

  async function decideDraft(d, action) {
    setBusy(true)
    try {
      await api(`/approvals/${d.id}/${action}`, 'POST', { version: d.version })
      notify(action === 'approve' ? `Sent via ${d.transport}.` : 'Draft rejected.')
      await Promise.all([refresh(), refreshInvs()])
    } catch (ex) {
      notify(ex.message, true)
    } finally {
      setBusy(false)
    }
  }

  async function runRecoveryAgent() {
    setBusy(true)
    try {
      const r = await api('/agent/run', 'POST', {})
      notify(r.summary || 'Recovery planning updated.')
      await Promise.all([refresh(), refreshInvs()])
    } catch (ex) {
      notify(ex.message, true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHead
        eyebrow="Receivables"
        title="Recovery"
        action={
          <div className="buttons">
            <Badge>{s.recovery_mode === 'automatic' ? 'Automatic recovery' : 'Manual approval'}</Badge>
            <Button kind="primary" disabled={busy || !s.active} onClick={runRecoveryAgent}>
              <Play size={15} /> Run AI recovery
            </Button>
          </div>
        }
      >
        Prioritized receivables queue, pending approval drafts across Gmail and WhatsApp, and payment commitments.
      </PageHead>

      <div className="metrics">
        <div>
          <span>Outstanding recoverable</span>
          <strong>{inr(sum.totals?.outstanding || 0)}</strong>
        </div>
        <div>
          <span>Overdue balance</span>
          <strong>{inr(sum.totals?.overdue || 0)}</strong>
        </div>
        <div>
          <span>Pending draft approvals</span>
          <strong>{pendingDrafts.length}</strong>
        </div>
        <div>
          <span>Active payment promises</span>
          <strong>{(sum.commitments || []).length}</strong>
        </div>
      </div>

      <section className="card">
        <div className="split">
          <h2>Pending approval drafts ({pendingDrafts.length})</h2>
          <Link to="/app/settings" className="textlink">
            Recovery settings <ArrowUpRight size={14} />
          </Link>
        </div>
        {pendingDrafts.length ? (
          pendingDrafts.map((d) => (
            <div className="listrow" key={d.id}>
              <div>
                <strong>
                  {d.number} · {d.buyer}
                </strong>{' '}
                <Badge>{d.transport}</Badge> <Badge>{d.kind}</Badge>
                <small>
                  To {d.address} · {d.subject}
                  {d.policy_reason ? ` · ${d.policy_reason}` : ''}
                </small>
              </div>
              <div className="buttons">
                <Link className="btn" to={'/app/invoices/' + d.invoice_id}>
                  Inspect
                </Link>
                <Button kind="primary" disabled={busy} onClick={() => decideDraft(d, 'approve')}>
                  Approve & send
                </Button>
                <Button kind="quiet" disabled={busy} onClick={() => decideDraft(d, 'reject')}>
                  Reject
                </Button>
              </div>
            </div>
          ))
        ) : (
          <Empty>No pending email or WhatsApp drafts awaiting approval.</Empty>
        )}
      </section>

<div className="dp-columns">
<section className="card"><h2>Active commitments</h2>{sum.commitments?.length?sum.commitments.map(c=><div className="listrow" key={c.id}><InvoiceLink id={c.invoice_id}>{c.buyer}</InvoiceLink><span>{day(c.promised_on)} · {inr(c.amount)}</span></div>):<Empty>No active commitments.</Empty>}</section>
<section className="card"><div className="split"><h2>Disputes and escalations</h2><Link className="textlink" to="/app/settings/automation">Recovery settings</Link></div>{queue.some(i=>i.disputed||i.clarify||i.payment_review||i.missed)?queue.filter(i=>i.disputed||i.clarify||i.payment_review||i.missed).map(i=><div className="listrow" key={i.id}><InvoiceLink id={i.id}>{i.number} · {i.buyer}</InvoiceLink><Badge>{i.disputed?'Dispute':i.missed?'Missed promise':i.payment_review?'Payment review':'Clarification'}</Badge></div>):<Empty>No flagged invoices in the queue.</Empty>}</section></div>
      <section className="card tablecard">
        <h2 style={{ padding: '16px 16px 0' }}>Prioritized recovery queue ({queue.length})</h2>
        {queue.length ? (
          <div className="scrolltable">
            <table>
              <thead>
                <tr>
                  {['Invoice', 'Buyer', 'Outstanding', 'Due date', 'Recovery status', 'Mode', ''].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {queue.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <InvoiceLink id={i.id}>{i.number}</InvoiceLink>
                      {i.is_test && <small className="test-tag">Test</small>}
                    </td>
                    <td>{i.buyer}</td>
                    <td><strong>{inr(i.outstanding)}</strong></td>
                    <td>{day(i.due)}</td>
                    <td>
                      <Badge>{i.recovery}</Badge>
                      {i.missed ? <small className="err-text"> · Missed promise</small> : null}
                    </td>
                    <td>{i.recovery_mode_override && i.recovery_mode_override !== 'inherit' ? i.recovery_mode_override : s.recovery_mode || 'manual'}</td>
                    <td>
                      <div className="buttons">
                        <Link className="btn" to={'/app/invoices/' + i.id}>
                          Open
                        </Link>
                        <a className="btn" href={'/api/invoices/' + i.id + '/evidence'}>
                          Evidence
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No open unpaid invoices requiring recovery.</Empty>
        )}
      </section>
    </>
  )
}
export function Invoices() {
  const { data, error, refresh } = useData('/invoices', true),
    { notify } = useApp(),
    [find, setFind] = useState(''),
    [status, setStatus] = useState('All statuses'),
    [sort, setSort] = useState('Priority'),
    [add, setAdd] = useState(false),
    [selectedIds, setSelectedIds] = useState(() => new Set()),
    [confirmDelete, setConfirmDelete] = useState(null),
    nav = useNavigate()
  if (!data) return <Load error={error} refresh={refresh} />
  const rows = data
    .filter(
      (i) =>
        (status === 'Archived' ? i.archived : !i.archived) &&
        (status === 'All statuses' ||
          status === 'Archived' ||
          i.financial === status ||
          i.recovery === status ||
          (status === 'Overdue' && i.overdue && Number(i.outstanding) > 0)) &&
        (i.number + ' ' + i.buyer).toLowerCase().includes(find.toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'Priority'
        ? b.priority - a.priority
        : sort === 'Largest balance'
          ? Number(b.outstanding) - Number(a.outstanding)
          : a.due.localeCompare(b.due),
    )
  const visibleIds = rows.map((r) => r.id)
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id))
  function toggleRow(id, checked) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }
  function toggleAllVisible(checked) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of visibleIds) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }
  async function executeDelete() {
    if (!confirmDelete) return
    if (confirmDelete.mode === 'single') {
      await api('/invoices/' + confirmDelete.invoice.id, 'DELETE')
      setSelectedIds((prev) => {
        const next = new Set(prev)
        next.delete(confirmDelete.invoice.id)
        return next
      })
      notify(`Deleted invoice ${confirmDelete.invoice.number}.`)
    } else if (confirmDelete.mode === 'selected') {
      const ids = [...selectedIds]
      const res = await api('/invoices/bulk-delete', 'POST', { ids })
      setSelectedIds(new Set())
      notify(`Deleted ${res.deleted} ${res.deleted === 1 ? 'invoice' : 'invoices'}.`)
    } else if (confirmDelete.mode === 'all') {
      const res = await api('/invoices', 'DELETE')
      setSelectedIds(new Set())
      notify(`Deleted all ${res.deleted} ${res.deleted === 1 ? 'invoice' : 'invoices'}.`)
    }
    setConfirmDelete(null)
    await refresh()
  }
  return (
    <>
      <PageHead eyebrow="Receivables" title="Invoices" action={<Add open={() => setAdd(true)} />}>
        Manage balances, documents and recovery actions.
      </PageHead>
      <div className="dp-strip"><span>Open invoices <b>{data.filter(i=>!i.archived&&Number(i.outstanding)>0).length}</b></span><span>Overdue <b>{data.filter(i=>i.overdue&&!i.archived&&Number(i.outstanding)>0).length}</b></span><span>Showing <b>{rows.length}</b></span></div>
 <section className="card tablecard"><div className="toolbar">
          <label className="search">
            <Search size={17} />
            <input
              aria-label="Search invoices"
              placeholder="Search buyer or invoice…"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
          </label>
          <select
            aria-label="Filter status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            {[
              'All statuses',
              'Overdue',
              'Unpaid',
              'Partially paid',
              'Paid',
              'Awaiting approval',
              'Payment promised',
              'Disputed',
              'Paused',
              'Archived',
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <select aria-label="Sort invoices" value={sort} onChange={(e) => setSort(e.target.value)}>
            {['Priority', 'Due date', 'Largest balance'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          {selectedIds.size > 0 && (
            <Button
              kind="danger"
              onClick={() => setConfirmDelete({ mode: 'selected', count: selectedIds.size })}
            >
              <Trash2 size={15} /> Delete selected ({selectedIds.size})
            </Button>
          )}
          {data.length > 0 && selectedIds.size === 0 && (
            <Button
              kind="quiet danger"
              onClick={() => setConfirmDelete({ mode: 'all', count: data.length })}
            >
              <Trash2 size={15} /> Delete all
            </Button>
          )}
        </div>
        {rows.length ? (
          <div className="scrolltable">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select all visible invoices"
                      checked={allVisibleSelected}
                      onChange={(e) => toggleAllVisible(e.target.checked)}
                    />
                  </th>
                  {[
                    'Invoice',
                    'Buyer',
                    'Total',
                    'Outstanding',
                    'Due date',
                    'Days overdue',
                    'Status',
                    '',
                  ].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={'Select ' + i.number}
                        checked={selectedIds.has(i.id)}
                        onChange={(e) => toggleRow(i.id, e.target.checked)}
                      />
                    </td>
                    <td>
                      <InvoiceLink id={i.id}>{i.number}</InvoiceLink>
                      {i.is_test && <small className="test-tag">Test</small>}
                    </td>
                    <td>{i.buyer}</td>
                    <td>{inr(i.total)}</td>
                    <td>
                      <strong>{inr(i.outstanding)}</strong>
                    </td>
                    <td>{day(i.due)}</td>
                    <td>{i.financial === 'Paid' ? '—' : i.overdue}</td>
                    <td>
                      <Badge>{i.recovery}</Badge>
                      {i.recovery_mode_override && i.recovery_mode_override !== 'inherit' && (
                        <>
                          {' '}
                          <Badge>{i.recovery_mode_override === 'automatic' ? 'Auto' : 'Manual'}</Badge>
                        </>
                      )}
                    </td>
                    <td>
                      <div className="row-actions-cell">
                        <Link
                          className="icon"
                          aria-label={'View ' + i.number}
                          to={'/app/invoices/' + i.id}
                        >
                          <ArrowUpRight size={17} />
                        </Link>
                        <button
                          type="button"
                          className="icon danger"
                          aria-label={'Delete ' + i.number}
                          onClick={() => setConfirmDelete({ mode: 'single', invoice: i })}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>
            {data.length
              ? 'No invoices match your search.'
              : 'Your workspace is empty. Add your first invoice to get started.'}
          </Empty>
        )}
      </section>
      {add && (
        <InvoiceForm
          onClose={() => setAdd(false)}
          onSaved={(id) => (id ? nav('/app/invoices/' + id) : refresh())}
        />
      )}
      {confirmDelete && (
        <Modal
          title={
            confirmDelete.mode === 'single'
              ? `Delete invoice ${confirmDelete.invoice.number}?`
              : confirmDelete.mode === 'selected'
                ? `Delete ${confirmDelete.count} selected ${confirmDelete.count === 1 ? 'invoice' : 'invoices'}?`
                : `Delete all ${confirmDelete.count} ${confirmDelete.count === 1 ? 'invoice' : 'invoices'}?`
          }
          onClose={() => setConfirmDelete(null)}
        >
          <p>
            This permanently removes the{' '}
            {confirmDelete.mode === 'single' ? 'invoice' : 'selected invoices'}, uploaded PDFs,
            inbox conversations, payment history, commitments and agent activity.
          </p>
          <div className="form-actions">
            <button type="button" onClick={() => setConfirmDelete(null)}>
              Cancel
            </button>
            <Button kind="danger" onClick={executeDelete}>
              <Trash2 size={15} />{' '}
              {confirmDelete.mode === 'single'
                ? 'Delete invoice'
                : confirmDelete.mode === 'selected'
                  ? 'Delete selected'
                  : 'Delete all'}
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
