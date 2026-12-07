import React, { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { X } from 'lucide-react'
import { AppContext, api, Load } from './common'
import { Landing, AuthPage } from './Public'
import { Layout, Overview, Invoices, RecoveryPage } from './Workspace'
import { Detail, InboxPage } from './Detail'
import { Business, AttendanceLink } from './Operations'
import { Workforce } from './Workforce'
import { Settings } from './Settings'
import { PaymentStatus } from './PaymentStatus'
import './styles.css'
function App() {
  const [user, setUser] = useState(undefined),
    [err, error] = useState(''),
    [toast, setToast] = useState(null),
    timer = useRef(),
    loc = useLocation()
  const load = () =>
    api('/auth/me')
      .then((r) => {
        setUser(r.user)
        error('')
      })
      .catch((e) => error(e.message))
  useEffect(() => {
    load()
  }, [])
  useEffect(() => {
    if (!loc.hash) window.scrollTo(0, 0)
  }, [loc.pathname])
  function notify(msg, bad = false) {
    setToast({ msg, bad })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(null), 8000)
  }
  return (
    <AppContext.Provider value={{ user, setUser, notify }}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<AuthPage key="login" />} />
        <Route path="/attendance" element={<AttendanceLink/>}/>
        <Route path="/signup" element={<AuthPage key="signup" signup />} />
        <Route path="/payment/status" element={<PaymentStatus />} />
        <Route
          path="/app"
          element={
            user === undefined ? (
              <Load error={err} refresh={load} />
            ) : user ? (
              <Layout />
            ) : (
              <Navigate to="/login" replace />
            )
          }
        >
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<Overview />} />
          <Route path="copilot" element={<Business section="copilot" />} />
          <Route path="invoices" element={<Invoices />} />
          <Route path="invoices/:id" element={<Detail />} />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="recovery" element={<RecoveryPage />} />
          <Route path="workforce" element={<Workforce section="workers" />} />
          <Route path="workforce/workers" element={<Workforce section="workers" />} />
          <Route path="workforce/tasks" element={<Workforce section="tasks" />} />
          <Route path="workforce/attendance" element={<Workforce section="attendance" />} />
          <Route path="workforce/payroll" element={<Workforce section="payments" />} />
          <Route path="workforce/notifications" element={<Workforce section="notifications" />} />
          <Route path="workforce/automation" element={<Workforce section="automation" />} />
          <Route path="business" element={<Business section="copilot" />} />
          <Route path="cash-flow" element={<Business section="cash" />} />
          <Route path="reports" element={<Business section="reports" />} />
          <Route path="activity" element={<Business section="activity" />} />
          <Route path="settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {toast && (
        <div className={'toast ' + (toast.bad ? 'bad' : '')} role={toast.bad ? 'alert' : 'status'}>
          {toast.msg}
          <button aria-label="Dismiss notification" onClick={() => setToast(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </AppContext.Provider>
  )
}
createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
)
