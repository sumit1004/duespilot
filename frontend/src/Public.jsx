import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  FileText,
  ShieldCheck,
  MailCheck,
  Wallet,
  LayoutDashboard,
  Inbox,
  Clock3,
  Layers,
  Route,
  Eye,
  EyeOff,
  PanelTop,
  CalendarDays,
  Menu,
  X,
} from 'lucide-react'
import { Brand, Field, Notice, Button, api, useApp } from './common'
const previewTotals = [
  ['Total outstanding', '₹4,24,200', Layers],
  ['Overdue amount', '₹3,62,700', Clock3],
  ['Verified recovered', '₹61,000', Wallet],
]
function Preview() {
  return (
    <div className="preview-rim">
      <div className="preview-window">
        <div className="windowbar">
          <div className="dots">
            <i />
            <i />
            <i />
          </div>
          <span>
            <ShieldCheck size={12} /> DuesPilot workspace
          </span>
          <small>Fictional preview</small>
        </div>
        <div className="preview-main">
          <div className="preview-side">
            <div className="mini-brand">
              <img src="/mark.svg" alt="" />
              DuesPilot
            </div>
            {[
              [LayoutDashboard, 'Overview'],
              [FileText, 'Invoices'],
              [Inbox, 'Inbox'],
            ].map(([Icon, t]) => (
              <span key={t}>
                <Icon size={14} />
                {t}
              </span>
            ))}
            <div className="mini-account">
              <i>NS</i>Northline Studio
            </div>
          </div>
          <div className="preview-content">
            <div className="pv-heading">
              <div>
                <small>Northline Studio</small>
                <h3>Receivables overview</h3>
              </div>
              <span className="pv-active">
                <i /> Agent active
              </span>
            </div>
            <div className="pv-stats">
              {previewTotals.map(([t, val, Icon]) => (
                <div key={t}>
                  <span>
                    <Icon size={13} />
                    {t}
                  </span>
                  <strong>{val}</strong>
                </div>
              ))}
            </div>
            <div className="pv-bottom">
              <div className="pv-queue">
                <strong>Needs your attention</strong>
                <div>
                  <i className="pv-icon">
                    <MailCheck size={16} />
                  </i>
                  <span>
                    <b>Review payment reminder</b>
                    <small>Forma Studio · NL-1042</small>
                  </span>
                  <ChevronRight size={14} />
                </div>
                <div>
                  <i className="pv-icon amber">
                    <Wallet size={16} />
                  </i>
                  <span>
                    <b>Verify buyer payment</b>
                    <small>Canvas House · NL-1049</small>
                  </span>
                  <ChevronRight size={14} />
                </div>
              </div>
              <div className="pv-agent">
                <span>
                  <Route size={16} /> Recovery assistant
                </span>
                <strong>Reminder ready for review</strong>
                <p>Invoice NL-1042 is overdue. A draft is waiting for your approval.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
export function Landing() {
  const nav = useNavigate(),
    { setUser } = useApp(),
    [menu, setMenu] = useState(false)
  async function demo() {
    await api('/auth/me')
    const r = await api('/auth/demo', 'POST', {})
    setUser(r.user)
    nav('/app/overview')
  }
  return (
    <div className="public">
      <header className="topnav">
        <div className="navinner">
          <Brand />
          <nav className={menu ? 'open' : ''}>
            <a href="#features" onClick={() => setMenu(false)}>
              Features
            </a>
            <a href="#how" onClick={() => setMenu(false)}>
              How it works
            </a>
          </nav>
          <div className="navright">
            <Link to="/login">Log in</Link>
            <Link className="btn primary" to="/signup">
              Get started <ArrowUpRight size={16} />
            </Link>
            <button
              aria-label="Toggle navigation"
              className="mobile-menu icon"
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X /> : <Menu />}
            </button>
          </div>
        </div>
      </header>
      <main>
        <section className="hero">
          <div className="hero-inner">
            <div className="product-label">
              <span>
                <Route size={13} />
              </span>{' '}
              AI-powered receivables
            </div>
            <h1>
              Stop chasing payments.
              <br />
              <em>Start growing your business.</em>
            </h1>
            <p>
              Upload your invoices, automate payment follow-ups, and let AI handle your receivables
              while you focus on growing your business.
            </p>
            <div className="hero-buttons">
              <Link className="btn primary" to="/signup">
                Get Started Free <ArrowRight size={17} />
              </Link>
              <Button onClick={demo}>
                <PanelTop size={16} /> Explore Demo
              </Button>
            </div>
            <Preview />
          </div>
        </section>
        <section id="how" className="public-section">
          <div className="section-intro">
            <div className="eyebrow">How it works</div>
            <h2>From invoice to verified payment.</h2>
            <p>
              When invoices, promises and email threads live in different places, follow-ups slip.
              Keep the whole conversation with the invoice.
            </p>
          </div>
          <div className="feature-grid">
            {[
              [
                FileText,
                'Upload',
                'Add an invoice, check the extracted details and confirm what is still owed.',
              ],
              [
                Route,
                'Automate',
                'Review a contextual draft and approve it. The assistant reads buyer replies and plans the next step.',
              ],
              [
                Wallet,
                'Recover',
                'Track promised dates, verify receipts and close the balance in your ledger.',
              ],
            ].map(([Icon, t, p]) => (
              <article key={t}>
                <i>
                  <Icon />
                </i>
                <h3>{t}</h3>
                <p>{p}</p>
              </article>
            ))}
          </div>
        </section>
        <section id="features" className="capabilities">
          <div className="public-section">
            <div className="section-intro">
              <div className="eyebrow">Workspace features</div>
              <h2>Every follow-up has context.</h2>
            </div>
            <div className="feature-grid">
              {[
                [
                  Inbox,
                  'A connected inbox',
                  'See drafts, replies, documents and review tasks alongside each buyer conversation.',
                ],
                [
                  CalendarDays,
                  'Payment commitments',
                  'Capture promised amounts and dates, and surface missed commitments for review.',
                ],
                [
                  ShieldCheck,
                  'Owner approval',
                  'Review every outgoing email. Only a seller-verified receipt changes the balance.',
                ],
              ].map(([Icon, t, p]) => (
                <article key={t}>
                  <i>
                    <Icon />
                  </i>
                  <h3>{t}</h3>
                  <p>{p}</p>
                </article>
              ))}
            </div>
            <div className="workflow">
              {[
                'Observe invoice',
                'Plan action',
                'Prepare draft',
                'Review reply',
                'Adapt follow-up',
              ].map((x, i) => (
                <React.Fragment key={x}>
                  <span>{x}</span>
                  {i < 4 && <ChevronRight size={16} />}
                </React.Fragment>
              ))}
            </div>
          </div>
        </section>
        <section className="final-cta">
          <div>
            <ShieldCheck size={26} />
            <h2>Your workspace. Your approval.</h2>
            <p>Private invoice files, isolated business records and verified payment tracking.</p>
          </div>
          <Link className="btn primary" to="/signup">
            Get Started Free <ArrowRight size={16} />
          </Link>
        </section>
      </main>
      <footer>
        <Brand />
        <span>Businesses should chase growth, not payments.</span>
      </footer>
    </div>
  )
}
export function AuthPage({ signup = false }) {
  const nav = useNavigate(),
    { setUser } = useApp(),
    [show, setShow] = useState(false),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit(e) {
    e.preventDefault()
    setErr('')
    const v = Object.fromEntries(new FormData(e.currentTarget))
    if (signup && v.confirm !== v.password) return setErr('Passwords must match.')
    setBusy(true)
    try {
      await api('/auth/me')
      const r = await api('/auth/' + (signup ? 'signup' : 'login'), 'POST', v)
      setUser(r.user)
      nav('/app/overview')
    } catch (e) {
      setErr(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="auth-page">
      <Brand />
      <section className="auth-card">
        <div className="eyebrow">DuesPilot workspace</div>
        <h1>{signup ? 'Create your account' : 'Welcome back'}</h1>
        <p>{signup ? 'Set up your business workspace.' : 'Log in to manage your receivables.'}</p>
        <form onSubmit={submit}>
          {signup && (
            <>
              <Field label="Full name" name="name" required maxLength={100} autoComplete="name" />
              <Field
                label="Business name"
                name="business"
                required
                maxLength={150}
                autoComplete="organization"
              />
            </>
          )}
          <Field label="Email address" type="email" name="email" required autoComplete="email" />
          <Field label="Password">
            <div className="password">
              <input
                required
                name="password"
                type={show ? 'text' : 'password'}
                minLength={signup ? 10 : 1}
                maxLength={64}
                pattern={signup ? '(?=.*[A-Za-z])(?=.*[0-9]).{10,}' : undefined}
                title="At least 10 characters, including a letter and number"
                autoComplete={signup ? 'new-password' : 'current-password'}
              />
              <button
                type="button"
                aria-label={show ? 'Hide password' : 'Show password'}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </Field>
          {signup && (
            <>
              <small>Use at least 10 characters, including a letter and a number.</small>
              <Field
                label="Confirm password"
                type={show ? 'text' : 'password'}
                name="confirm"
                required
                autoComplete="new-password"
              />
            </>
          )}
          <Notice bad>{err}</Notice>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Please wait…' : signup ? 'Create workspace' : 'Log in'}{' '}
            <ArrowRight size={16} />
          </button>
        </form>
        <p>
          {signup ? 'Already have an account?' : 'New to DuesPilot?'}{' '}
          <Link to={signup ? '/login' : '/signup'}>{signup ? 'Log in' : 'Create an account'}</Link>
        </p>
      </section>
    </main>
  )
}
