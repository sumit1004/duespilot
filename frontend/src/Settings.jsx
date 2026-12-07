import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Save, ShieldCheck, RefreshCw, LogOut } from 'lucide-react'
import { PageHead, useData, Load, api, Field, Button, Notice, Badge, useApp, Modal } from './common'
export function Settings() {
  const { data: s, error, refresh } = useData('/settings'),
    { setUser, notify } = useApp(),
    nav = useNavigate(),
    [test, setTest] = useState(null),
    [diagnostic, setDiagnostic] = useState(null),
    [err, setErr] = useState(''),
    [busy, wait] = useState(false)
  if (!s) return <Load error={error} refresh={refresh} />
  async function save(e) {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.currentTarget))
    wait(true)
    setErr('')
    try {
      await api('/settings', 'PATCH', {
        ...f,
        active: f.active === 'on',
        interval_days: Number(f.interval_days),
        max_reminders: Number(f.max_reminders),
      })
      setUser((await api('/auth/me')).user)
      await refresh()
      notify('Workspace preferences saved.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      wait(false)
    }
  }
  async function change(e) {
    e.preventDefault()
    const el = e.currentTarget,
      f = Object.fromEntries(new FormData(el))
    wait(true)
    setErr('')
    try {
      await api('/auth/change-password', 'POST', f)
      el.reset()
      notify('Password updated.')
    } catch (ex) {
      setErr(ex.message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <PageHead eyebrow="Account" title="Workspace settings">
        Manage your business profile, mailbox and follow-up policy.
      </PageHead>
      <Notice bad>{err}</Notice>
      <form className="card" onSubmit={save}>
        <h2>Business & communication</h2>
        <div className="formgrid">
          <Field label="Business name" name="name" defaultValue={s.name} required maxLength={150} />
          <Field label="Workspace ID" value={s.business_id} readOnly />
          <Field
            label="Reminder interval (days)"
            name="interval_days"
            type="number"
            min="1"
            max="90"
            defaultValue={s.interval_days}
            required
          />
          <Field
            label="Maximum reminders"
            name="max_reminders"
            type="number"
            min="1"
            max="10"
            defaultValue={s.max_reminders}
            required
          />
          <Field label="Communication tone">
            <select name="tone" defaultValue={s.tone}>
              {['Professional', 'Friendly', 'Firm'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </Field>
          <Field label="Email language">
            <select name="language" defaultValue={s.language}>
              <option>English</option>
              <option>Hindi</option>
            </select>
          </Field>
        </div>
        <label className="check">
          <input type="checkbox" name="active" defaultChecked={s.active} />
          Recovery assistant active
        </label>
        <button className="btn primary" disabled={busy}>
          <Save size={16} />
          Save settings
        </button>
      </form>
      <section className="card">
        <div className="split">
          <h2>Email connection</h2>
          <Badge>{s.transport}</Badge>
        </div>
        <p>
          {s.mailbox ||
            'Email is not connected to this workspace. A local administrator can bind a dedicated test mailbox to one live business using its workspace ID.'}
        </p>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={async () => setTest(await api('/settings/test-email', 'POST', {}))}
        >
          <ShieldCheck size={16} />
          Test SMTP and IMAP
        </Button>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={() => setDiagnostic({ address: s.mailbox, key: crypto.randomUUID() })}
        >
          Send test email
        </Button>
        <Button
          disabled={s.transport !== 'Gmail'}
          onClick={async () => {
            const r = await api('/inbox/sync', 'POST', {})
            await refresh()
            notify(r.imported + ' replies imported.')
          }}
        >
          Sync inbox
        </Button>
        <p>
          Last inbox sync (UTC) · {s.sync?.last_success || 'No successful sync yet'}
          <br />
          Last invoice email submission (UTC) · {s.last_submission || 'None yet'}
        </p>
        <Notice bad>{s.sync?.error}</Notice>
        {diagnostic && (
          <Modal title="Confirm test email" onClose={() => setDiagnostic(null)}>
            <Field
              label="Authorized test recipient"
              type="email"
              value={diagnostic.address}
              onChange={(e) => setDiagnostic({ ...diagnostic, address: e.target.value })}
            />
            <Button
              onClick={async () => {
                try {
                  const r = await api('/settings/send-test', 'POST', {
                    ...diagnostic,
                    confirmed: true,
                  })
                  notify(r.summary)
                } finally {
                  setDiagnostic(null)
                }
              }}
            >
              Confirm and send test email
            </Button>
          </Modal>
        )}
        {test && (
          <Notice>
            SMTP · {test.SMTP} &nbsp; IMAP · {test.IMAP}
          </Notice>
        )}
        <p>
          Gemini ·{' '}
          {s.ai
            ? 'Configured (' + s.model + ')'
            : 'Disconnected. Configure the API key in backend/.env.'}
        </p>
      </section>
      {!s.demo && (
        <form className="card" onSubmit={change}>
          <h2>Change password</h2>
          <div className="formgrid">
            <Field
              label="Current password"
              name="current"
              type="password"
              autoComplete="current-password"
              required
            />
            <Field
              label="New password"
              name="password"
              type="password"
              minLength={10}
              maxLength={64}
              pattern="(?=.*[A-Za-z])(?=.*[0-9]).{10,}"
              autoComplete="new-password"
              required
            />
          </div>
          <button className="btn" disabled={busy}>
            Update password
          </button>
        </form>
      )}
      <div className="buttons">
        <Button
          onClick={async () => {
            await api('/auth/logout', 'POST', {})
            setUser(null)
            nav('/')
          }}
        >
          <LogOut size={15} />
          Log out
        </Button>
      </div>
    </>
  )
}
