import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  ChevronRight,
  ArrowUpRight,
  FileText,
  ShieldCheck,
  Wallet,
  Inbox,
  Route,
  Eye,
  EyeOff,
  CalendarDays,
  Menu,
  X,
} from 'lucide-react'
import { Brand, Field, Notice, Button, api, useApp } from './common'
export function Landing() {
  const nav = useNavigate(),
    { setAuthUser } = useApp(),
    [menu, setMenu] = useState(false),
    [demoBusy, setDemoBusy] = useState(false),
    [demoError, setDemoError] = useState('')
  async function enterDemo() {
    setDemoBusy(true)
    setDemoError('')
    try {
      const r = await api('/demo/enter', 'POST', {})
      if (!r?.user?.demo || !r.demoMode) throw new Error('Demo authorization was not confirmed.')
      setAuthUser(r.user)
      nav('/app/overview')
    } catch (e) {
      setDemoError(e.message)
    } finally {
      setDemoBusy(false)
    }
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
            <button className="btn" type="button" onClick={enterDemo} disabled={demoBusy}>
              {demoBusy ? 'Opening demo…' : 'Explore Demo'}
            </button>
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
              <button className="btn" type="button" onClick={enterDemo} disabled={demoBusy}>
                {demoBusy ? 'Opening demo…' : 'Explore Demo'} <ArrowRight size={17} />
              </button>
              <a className="btn" href="#how">
                How it works
              </a>
            </div>
            {demoError && <p className="notice bad" role="alert">{demoError}</p>}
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
    { setAuthUser } = useApp(),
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
      setAuthUser(r.user)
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
