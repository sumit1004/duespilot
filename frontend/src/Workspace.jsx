import React, { useState } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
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

const NAV_GROUPS = [
  {
    key: 'workspace',
    label: 'Workspace',
    items: [
      [LayoutDashboard, 'Overview', '/app/overview'],
      [Bot, 'AI Copilot', '/app/copilot'],
    ],
  },
  {
    key: 'receivables',
    label: 'Receivables',
    items: [
      [FileText, 'Invoices', '/app/invoices'],
      [Inbox, 'Inbox', '/app/inbox'],
      [Route, 'Recovery', '/app/recovery'],
    ],
  },
  {
    key: 'workforce',
    label: 'Workforce',
    items: [
      [Users, 'Workers', '/app/workforce/workers'],
      [ListChecks, 'Tasks', '/app/workforce/tasks'],
      [MapPin, 'Attendance', '/app/workforce/attendance'],
      [Wallet, 'Payroll', '/app/workforce/payroll'],
      [Bell, 'Notifications', '/app/workforce/notifications'],
      [Zap, 'Automation', '/app/workforce/automation'],
    ],
  },
  {
    key: 'business',
    label: 'Business',
    items: [
      [TrendingUp, 'Cash Flow', '/app/cash-flow'],
      [FileBarChart2, 'Reports', '/app/reports'],
      [Activity, 'Agent Activity', '/app/activity'],
    ],
  },
  {
    key: 'system',
    label: 'System',
    items: [[Gear, 'Settings', '/app/settings']],
  },
]

const fmtPaise = (p) => {
  const n = BigInt(p || 0)
  return '₹' + (n / 100n).toLocaleString('en-IN') + (n % 100n ? '.' + String(n % 100n).padStart(2, '0') : '')
}

export function Layout() {
  const { user, setUser } = useApp(),
    nav = useNavigate(),
    [menu, setMenu] = useState(false),
    [mobileNav, setMobileNav] = useState(false),
    [collapsed, setCollapsed] = useState({})

  function toggleGroup(k) {
    setCollapsed((prev) => ({ ...prev, [k]: !prev[k] }))
  }

  return (
    <div className="shell">
      <aside className={'side ' + (mobileNav ? 'open' : '')}>
        <div className="side-top-row">
          <Brand />
          <button
            type="button"
            className="mobile-nav-toggle"
            aria-label={mobileNav ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileNav}
            onClick={() => setMobileNav(!mobileNav)}
          >
            {mobileNav ? <X size={18} /> : <Menu size={18} />}
          </button>
        </div>
        <div className="workspace-name">
          <span>{user.business.slice(0, 1)}</span>
          <div>
            <strong>{user.business}</strong>
            <small>Business workspace</small>
          </div>
        </div>
        <nav aria-label="Workspace navigation" className={mobileNav ? 'nav-open' : ''}>
          {NAV_GROUPS.map((group) => {
            const isClosed = !!collapsed[group.key]
            return (
              <div className="nav-group" key={group.key}>
                <button
                  type="button"
                  className="nav-group-toggle"
                  aria-expanded={!isClosed}
                  onClick={() => toggleGroup(group.key)}
                >
                  <span>{group.label.toUpperCase()}</span>
                  {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
                {!isClosed && (
                  <div className="nav-group-items">
                    {group.items.map(([Icon, label, to]) => (
                      <NavLink key={to} to={to} onClick={() => setMobileNav(false)}>
                        <Icon size={17} />
                        {label}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
        <div className="profile">
          {menu && (
            <div className="profile-menu">
              <Button
                onClick={async () => {
                  await api('/auth/logout', 'POST', {})
                  setUser(null)
                  nav('/')
                }}
              >
                <LogOut size={16} />
                Log out
              </Button>
            </div>
          )}
          <button onClick={() => setMenu(!menu)} aria-expanded={menu}>
            <span className="avatar">
              {user.name
                .split(' ')
                .map((s) => s[0])
                .slice(0, 2)
                .join('')}
            </span>
            <span>
              {user.name}
              <small>Account</small>
            </span>
            <ChevronDown size={15} />
          </button>
        </div>
      </aside>
      <main className="appmain">
        <div className="appbar">
          <span>
            <PanelLeft size={16} /> Workspace <ChevronRight size={13} /> {user.business}
          </span>
        </div>
        <div className="appbody">
          <Outlet />
        </div>
      </main>
    </div>
  )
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
    [q, setQ] = useState(''),
    [copilotBusy, setCopilotBusy] = useState(false),
    [copilotRes, setCopilotRes] = useState(null),
    nav = useNavigate()
  if (!d) return <Load error={error} refresh={refresh} />
  const s = d.settings
  async function act(path) {
    const r = await api(path, 'POST', {})
    notify(r.summary || 'Assistant updated.')
    await Promise.all([refresh(), refreshOps(), refreshWf()])
  }
  async function runQuickCopilot(e) {
    e.preventDefault()
    if (!q.trim() || copilotBusy) return
    setCopilotBusy(true)
    try {
      const r = await api('/operations/copilot', 'POST', {
        instruction: q.trim(),
        key: crypto.randomUUID(),
      })
      setCopilotRes(r)
      await Promise.all([refresh(), refreshOps(), refreshWf()])
    } catch (ex) {
      setCopilotRes({ status: 'Failed', summary: ex.message })
    } finally {
      setCopilotBusy(false)
    }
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
  const att = ops?.attendanceSummary || {
    activeWorkers: wf?.metrics?.active || 0,
    checkInsToday: 0,
    checkOutsToday: 0,
    noCheckInToday: wf?.metrics?.active || 0,
    exceptionsToday: 0,
    remoteToday: 0,
  }
  const cash = ops?.cash || {}
  const impact = ops?.impact || {}
  const shortageAlert = cash.projected && String(cash.projected).startsWith('-')
  const submittedTasks = tasks.filter((t) => t.state === 'Submitted')
  const overdueTasks = tasks.filter((t) => isTaskOpen(t) && nowStr && t.deadline < nowStr)
  const unifiedAttentionCount =
    d.actions.length + submittedTasks.length + overdueTasks.length + (ops?.incomingReview?.length || 0)

  const recentFeed =
    ops?.unifiedActivity?.length > 0 ? ops.unifiedActivity.slice(0, 10) : d.activity

  return (
    <>
      <PageHead
        eyebrow={s.name}
        title={'Welcome, ' + user.name.split(' ')[0]}
        action={<Add open={() => setAdd(true)} />}
      >
        Unified overview of receivables, workforce, tasks, attendance, and cash flow.
      </PageHead>

      <div className="quick-actions-row">
        <Button onClick={() => setAdd(true)}>
          <Plus size={14} /> Add invoice
        </Button>
        <Button onClick={() => nav('/app/workforce/workers')}>
          <Users size={14} /> Add worker
        </Button>
        <Button onClick={() => nav('/app/workforce/tasks')}>
          <ListChecks size={14} /> Assign task
        </Button>
        <Button onClick={() => nav('/app/workforce/notifications')}>
          <Send size={14} /> Send notification
        </Button>
        <Button onClick={() => nav('/app/copilot')}>
          <Bot size={14} /> Ask AI Copilot
        </Button>
        <Button onClick={generateReportNow}>
          <FileBarChart2 size={14} /> Generate report
        </Button>
      </div>

      <section className="card compact-copilot-card">
        <form className="toolbar" style={{ marginBottom: copilotRes ? 10 : 0 }} onSubmit={runQuickCopilot}>
          <input
            aria-label="Ask AI Copilot"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Ask AI Copilot in English or Hinglish (e.g. Aaj business ka status batao, Pending invoices dikhao)"
            required
          />
          <Button type="submit" kind="primary" disabled={copilotBusy || !q.trim()}>
            <Bot size={15} /> {copilotBusy ? 'Running...' : 'Run Copilot'}
          </Button>
          <Link className="btn" to={q.trim() ? '/app/copilot?q=' + encodeURIComponent(q.trim()) : '/app/copilot'}>
            Open full Copilot
          </Link>
        </form>
        {copilotRes && (
          <div className="copilot-inline-result">
            <div className="split">
              <Badge>{copilotRes.status || 'Completed'}</Badge>
              <button type="button" className="btn quiet" onClick={() => setCopilotRes(null)}>
                Dismiss
              </button>
            </div>
            <p className="pre" style={{ margin: '6px 0 0' }}>{copilotRes.summary}</p>
          </div>
        )}
      </section>

      <Notice bad>{error}</Notice>

      <div className="overview-domains-grid">
        <section className="card domain-summary-card">
          <div className="split">
            <h3>
              <Layers size={16} /> Receivables
            </h3>
            <Link to="/app/recovery" className="textlink">
              Recovery <ArrowUpRight size={13} />
            </Link>
          </div>
          <div className="domain-kv-grid">
            <div>
              <small>Total outstanding</small>
              <strong>{inr(d.totals.outstanding)}</strong>
            </div>
            <div>
              <small>Overdue amount</small>
              <strong>{inr(d.totals.overdue)}</strong>
            </div>
            <div>
              <small>Verified live</small>
              <strong>{inr(d.totals.recovered)}</strong>
            </div>
            <div>
              <small>Verified Test Mode</small>
              <strong>{inr(d.totals.test_recovered || 0)}</strong>
            </div>
            <div>
              <small>Pending reviews</small>
              <strong>{d.actions.length}</strong>
            </div>
            <div>
              <small>Commitments</small>
              <strong>{d.commitments.length}</strong>
            </div>
          </div>
          <div className="metrics-sub" style={{ margin: '10px 0 0', padding: '8px 10px' }}>
            <span>
              Razorpay recovered: <strong>{inr(d.totals.razorpay_recovered || 0)}</strong>
            </span>
            <span>
              Manual recovered: <strong>{inr(d.totals.manual_recovered || 0)}</strong>
            </span>
            <span>
              <strong>{d.totals.paid_count || 0}</strong> Paid · <strong>{d.totals.partial_count || 0}</strong> Partial · <strong>{d.totals.unpaid_count || 0}</strong> Unpaid
            </span>
            <span>
              Active links: <strong>{d.totals.pending_links_count || 0}</strong>
            </span>
          </div>
        </section>

        <section className="card domain-summary-card">
          <div className="split">
            <h3>
              <Users size={16} /> Workforce & Payroll
            </h3>
            <Link to="/app/workforce/payroll" className="textlink">
              Payroll <ArrowUpRight size={13} />
            </Link>
          </div>
          {wf ? (
            <div className="domain-kv-grid">
              <div>
                <small>Active workers</small>
                <strong>{wf.metrics.active} / {wf.metrics.total}</strong>
              </div>
              <div>
                <small>Generated payroll ({wf.period})</small>
                <strong>{wf.metrics.payrollGenerated ? fmtPaise(wf.metrics.generated) : 'Not generated'}</strong>
              </div>
              <div>
                <small>Verified salary paid</small>
                <strong>{fmtPaise(wf.metrics.paid)}</strong>
              </div>
              <div>
                <small>Pending payroll</small>
                <strong>{fmtPaise(wf.metrics.pending)}</strong>
              </div>
            </div>
          ) : (
            <Empty>Loading workforce summary…</Empty>
          )}
        </section>

        <section className="card domain-summary-card">
          <div className="split">
            <h3>
              <ListChecks size={16} /> Tasks & Attendance
            </h3>
            <Link to="/app/workforce/tasks" className="textlink">
              Tasks <ArrowUpRight size={13} />
            </Link>
          </div>
          {ops ? (
            <div className="domain-kv-grid">
              <div>
                <small>Tasks (Open / In progress)</small>
                <strong>{taskCounts.open} / {taskCounts.inProgress}</strong>
              </div>
              <div>
                <small>Submitted / Completed / Overdue</small>
                <strong>{taskCounts.submitted} / {taskCounts.completed} / {taskCounts.overdue}</strong>
              </div>
              <div>
                <small>Today check-ins / outs</small>
                <strong>{att.checkInsToday} in · {att.checkOutsToday} out</strong>
              </div>
              <div>
                <small>No check-in / Exceptions</small>
                <strong>{att.noCheckInToday} none · {att.exceptionsToday} ex ({att.remoteToday} remote)</strong>
              </div>
            </div>
          ) : (
            <Empty>Loading tasks and attendance…</Empty>
          )}
        </section>

        <section className="card domain-summary-card">
          <div className="split">
            <h3>
              <TrendingUp size={16} /> Cash Flow & Impact
            </h3>
            <Link to="/app/cash-flow" className="textlink">
              Cash Flow <ArrowUpRight size={13} />
            </Link>
          </div>
          {ops ? (
            <div className="domain-kv-grid">
              <div>
                <small>Available cash snapshot</small>
                <strong>{cash.cash !== null && cash.cash !== undefined ? inr(cash.cash) : 'Not set'}</strong>
              </div>
              <div>
                <small>Expected collections</small>
                <strong>{inr(cash.expected || 0)}</strong>
              </div>
              <div>
                <small>Projected cash balance</small>
                <strong className={shortageAlert ? 'err-text' : ''}>
                  {cash.projected !== null && cash.projected !== undefined
                    ? inr(cash.projected)
                    : 'Set cash snapshot'}
                </strong>
              </div>
              <div>
                <small>Priority accounts / Auto reminders</small>
                <strong>
                  {(cash.priorities || []).length} priorities · {impact['Automated buyer reminders'] || 0} auto
                </strong>
              </div>
            </div>
          ) : (
            <Empty>Loading cash flow intelligence…</Empty>
          )}
        </section>
      </div>

      {shortageAlert && (
        <Notice bad>
          Potential month-end cash shortage projected ({inr(cash.projected)}). Review{' '}
          <Link to="/app/cash-flow">Cash Flow & priorities</Link>.
        </Notice>
      )}

      <div className="overview-grid">
        <section className="assistant-card">
          <div className="agent-icon">
            <Route size={25} />
          </div>
          <div>
            <h2>
              AI recovery assistant <Badge>{s.active ? 'Active' : 'Paused'}</Badge>{' '}
              <Badge>
                {s.autopilot_paused
                  ? 'Autopilot paused'
                  : s.recovery_mode === 'automatic'
                    ? 'Automatic mode'
                    : 'Manual approval'}
              </Badge>
            </h2>
            <p>
              {d.latest?.summary ||
                (d.actions.length
                  ? d.actions.length + ' receivables items are ready for your review.'
                  : 'Add an invoice to start planning follow-ups.')}
            </p>
            <small>
              {s.ai ? `Gemini (${s.model})` : 'Gemini disconnected'} · Last successful run{' '}
              {d.last ? stamp(d.last.created_at) : '—'} ·{' '}
              <Link className="textlink" to="/app/settings">
                Settings
              </Link>
            </small>
          </div>
          <div className="buttons">
            <Button kind="primary" disabled={!s.active} onClick={() => act('/agent/run')}>
              <Play size={15} />
              Run AI agent
            </Button>
            <Button onClick={() => act('/agent/' + (s.active ? 'pause' : 'resume'))}>
              {s.active ? <Pause size={15} /> : <Play size={15} />} {s.active ? 'Pause' : 'Resume'}
            </Button>
          </div>
        </section>

        <section className="assistant-card">
          <div className="agent-icon">
            <Zap size={25} />
          </div>
          <div>
            <h2>
              Workforce Autopilot{' '}
              <Badge>
                {wf?.settings?.paused
                  ? 'Emergency pause'
                  : wf?.settings?.autopilot
                    ? 'Active'
                    : 'Manual'}
              </Badge>
            </h2>
            <p>
              Shared WhatsApp:{' '}
              <strong>{wf?.whatsapp?.connected ? `Connected (${wf.whatsapp.phoneNumber || 'Active'})` : 'Disconnected'}</strong>{' '}
              · Scheduled reminders: <strong>{wf?.metrics?.scheduled ?? 0}</strong>
            </p>
            <small>
              Default channel: {wf?.settings?.channel === 'email' ? 'Gmail' : 'WhatsApp'} ·{' '}
              <Link className="textlink" to="/app/workforce/automation">
                Automation
              </Link>{' '}
              ·{' '}
              <Link className="textlink" to="/app/settings#whatsapp">
                WhatsApp connection
              </Link>
            </small>
          </div>
        </section>
      </div>

      <div className="overview-grid">
        <section className="card">
          <h2>
            Needs attention <small>{unifiedAttentionCount}</small>
          </h2>
          {unifiedAttentionCount > 0 ? (
            <>
              {d.actions.slice(0, 6).map((t) => (
                <Link className="actionrow" key={t.kind + t.id} to={'/app/invoices/' + t.invoice_id}>
                  <i>
                    <MailCheck size={18} />
                  </i>
                  <div>
                    <strong>{t.kind === 'Approval' ? 'Review draft' : t.kind}</strong>
                    <span>
                      {t.buyer} · {t.number}
                    </span>
                  </div>
                  <ArrowUpRight size={16} />
                </Link>
              ))}
              {submittedTasks.slice(0, 4).map((t) => (
                <Link className="actionrow" key={'sub-' + t.id} to="/app/workforce/tasks">
                  <i>
                    <ClipboardCheck size={18} />
                  </i>
                  <div>
                    <strong>Review submitted task: TASK-{t.id}</strong>
                    <span>
                      {t.title} · {t.name}
                    </span>
                  </div>
                  <ArrowUpRight size={16} />
                </Link>
              ))}
              {overdueTasks.slice(0, 4).map((t) => (
                <Link className="actionrow" key={'ov-' + t.id} to="/app/workforce/tasks">
                  <i>
                    <Clock3 size={18} />
                  </i>
                  <div>
                    <strong>Overdue task: TASK-{t.id}</strong>
                    <span>
                      {t.title} · {t.name} · Due {t.deadline}
                    </span>
                  </div>
                  <ArrowUpRight size={16} />
                </Link>
              ))}
              {(ops?.incomingReview || []).slice(0, 3).map((r, idx) => (
                <Link className="actionrow" key={'ir-' + idx} to="/app/activity">
                  <i>
                    <Bell size={18} />
                  </i>
                  <div>
                    <strong>Incoming WhatsApp review needed</strong>
                    <span>{r.phone} · {String(r.body || '').slice(0, 60)}</span>
                  </div>
                  <ArrowUpRight size={16} />
                </Link>
              ))}
            </>
          ) : (
            <Empty>All caught up. No pending approvals, overdue tasks, or reviews.</Empty>
          )}
        </section>

        <section className="card">
          <h2>Upcoming commitments & priorities</h2>
          {d.commitments.length || (cash.priorities || []).length ? (
            <>
              {d.commitments.slice(0, 5).map((c) => (
                <div className="listrow" key={c.id}>
                  <div>
                    <InvoiceLink id={c.invoice_id}>{c.buyer}</InvoiceLink>
                    <small>
                      {day(c.promised_on)} · {c.state}
                    </small>
                  </div>
                  <strong>{inr(c.amount)}</strong>
                </div>
              ))}
              {(cash.priorities || []).slice(0, 4).map((p) => (
                <div className="listrow" key={'pri-' + p.id}>
                  <div>
                    <InvoiceLink id={p.id}>{p.number} · {p.buyer}</InvoiceLink>
                    <small>Priority recovery · Due {day(p.due)}</small>
                  </div>
                  <strong>{inr(p.outstanding)}</strong>
                </div>
              ))}
            </>
          ) : (
            <Empty>No upcoming payment promises or overdue priorities.</Empty>
          )}
        </section>
      </div>

      <section className="card">
        <div className="split">
          <h2>Recent agent activity</h2>
          <Link to="/app/activity" className="textlink">
            Full activity log <ArrowUpRight size={14} />
          </Link>
        </div>
        <ActivityList rows={recentFeed} />
      </section>

      {add && (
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
        title="Recovery workspace"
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
      <section className="card tablecard">
        <div className="toolbar">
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
