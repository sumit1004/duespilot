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
  CalendarDays,
  ChevronRight,
  MailCheck,
  PanelLeft,
  Trash2,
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
export function Layout() {
  const { user, setUser } = useApp(),
    nav = useNavigate(),
    [menu, setMenu] = useState(false)
  return (
    <div className="shell">
      <aside className="side">
        <Brand />
        <div className="workspace-name">
          <span>{user.business.slice(0, 1)}</span>
          <div>
            <strong>{user.business}</strong>
            <small>Business workspace</small>
          </div>
        </div>
        <nav aria-label="Workspace navigation">
          {[
            [LayoutDashboard, 'Overview', 'overview'],
            [FileText, 'Invoices', 'invoices'],
            [Inbox, 'Inbox', 'inbox'],
            [Users,'Workforce','workforce'],
          ].map(([Icon, label, path]) => (
            <NavLink key={path} to={'/app/' + path}>
              <Icon size={19} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="profile">
          {menu && (
            <div className="profile-menu">
              <Link to="/app/settings" onClick={() => setMenu(false)}>
                <Gear size={16} />
                Settings
              </Link>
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
      {rows.slice(0, 12).map((r) => (
        <div key={r.id}>
          <i>
            <Activity size={15} />
          </i>
          <section>
            <p>{r.summary}</p>
            <small>
              {r.number && <InvoiceLink id={r.invoice_id}>{r.number}</InvoiceLink>}{' '}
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
    [add, setAdd] = useState(false),
    nav = useNavigate()
  if (!d) return <Load error={error} refresh={refresh} />
  const s = d.settings
  async function act(path) {
    const r = await api(path, 'POST', {})
    notify(r.summary || 'Assistant updated.')
    await refresh()
  }
  return (
    <>
      <PageHead
        eyebrow={s.name}
        title={'Welcome, ' + user.name.split(' ')[0]}
        action={<Add open={() => setAdd(true)} />}
      >
        Your receivables at a glance.
      </PageHead>
      <Notice bad>{error}</Notice>
      <div className="metrics">
        {[
          [Layers, 'Total outstanding', inr(d.totals.outstanding)],
          [Clock3, 'Overdue amount', inr(d.totals.overdue)],
          [Wallet, 'Verified recovered', inr(d.totals.recovered)],
          [ClipboardCheck, 'Needs attention', d.actions.length],
        ].map(([Icon, t, val]) => (
          <div key={t}>
            <span>
              <Icon size={16} />
              {t}
            </span>
            <strong>{val}</strong>
          </div>
        ))}
      </div>
      <div className="metrics-sub">
        <span>
          Razorpay recovered: <strong>{inr(d.totals.razorpay_recovered || 0)}</strong>
        </span>
        <span>
          Manual recovered: <strong>{inr(d.totals.manual_recovered || 0)}</strong>
        </span>
        {(Number(d.totals.test_recovered || 0) > 0 ||
          Number(d.totals.test_outstanding || 0) > 0 ||
          s?.payment?.mode === 'test') && (
          <span>
            Test Mode recovered: <strong>{inr(d.totals.test_recovered || 0)}</strong>
          </span>
        )}
        <span>
          Status: <strong>{d.totals.paid_count || 0}</strong> Paid ·{' '}
          <strong>{d.totals.partial_count || 0}</strong> Partial ·{' '}
          <strong>{d.totals.unpaid_count || 0}</strong> Unpaid
        </span>
        <span>
          Active links: <strong>{d.totals.pending_links_count || 0}</strong>
          {Number(d.totals.reconciliation_issues_count || 0) > 0 && (
            <>
              {' · '}
              <strong className="err-text">
                {d.totals.reconciliation_issues_count} review needed
              </strong>
            </>
          )}
          {Number(d.totals.refunded || 0) > 0 && (
            <>
              {' · '}Refunded: <strong>{inr(d.totals.refunded)}</strong>
            </>
          )}
        </span>
      </div>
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
                ? d.actions.length + ' items are ready for your review.'
                : 'Add an invoice to start planning follow-ups.')}
          </p>
          <small>
            {s.ai ? `Gemini (${s.model})` : 'Gemini disconnected'} · Last successful run{' '}
            {d.last ? stamp(d.last.created_at) : '—'} ·{' '}
            <Link className="textlink" to="/app/settings">
              Recovery & AI settings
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
      <div className="overview-grid">
        <section className="card">
          <h2>
            Needs your attention <small>{d.actions.length}</small>
          </h2>
          {d.actions.length ? (
            d.actions.map((t) => (
              <Link className="actionrow" key={t.kind + t.id} to={'/app/invoices/' + t.invoice_id}>
                <i>
                  <MailCheck size={18} />
                </i>
                <div>
                  <strong>{t.kind === 'Approval' ? 'Review email draft' : t.kind}</strong>
                  <span>
                    {t.buyer} · {t.number}
                  </span>
                </div>
                <ArrowUpRight size={16} />
              </Link>
            ))
          ) : (
            <Empty>No open reviews. Add invoices to track recovery.</Empty>
          )}
        </section>
        <section className="card">
          <h2>Upcoming commitments</h2>
          {d.commitments.length ? (
            d.commitments.map((c) => (
              <div className="listrow" key={c.id}>
                <div>
                  <InvoiceLink id={c.invoice_id}>{c.buyer}</InvoiceLink>
                  <small>
                    {day(c.promised_on)} · {c.state}
                  </small>
                </div>
                <strong>{inr(c.amount)}</strong>
              </div>
            ))
          ) : (
            <Empty>No upcoming payment promises.</Empty>
          )}
        </section>
      </div>
      <section className="card">
        <h2>Recent agent activity</h2>
        <ActivityList rows={d.activity} />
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
