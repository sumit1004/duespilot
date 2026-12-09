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
import './design.css'
function Legacy({to}){
 const {search,hash}=useLocation()
 const settings={whatsapp:'integrations',gmail:'integrations',ai:'integrations',razorpay:'integrations',workforce:'automation',recovery:'automation',attendance:'attendance','owner-commands':'owner',reports:'reports',account:'account'}
 const category=settings[hash.slice(1)]
 if(!to&&!category)return <Settings key="general" category="general"/>
 return <Navigate replace to={{pathname:to||'/app/settings/'+category,search,hash}}/>
}
function App() {
  const [user, setUser] = useState(undefined),
    [err, error] = useState(''),
    [toast, setToast] = useState(null),
    [refreshVersion, setRefreshVersion] = useState(0),
    timer = useRef(),
    loc = useLocation()
  const authLoad = useRef(0)
  const setAuthUser = (nextUser) => {
    // Any explicit auth transition (login, demo entry/exit, or reset) wins over
    // an older /auth/me request that may still be in flight.
    authLoad.current++
    setUser(nextUser)
  }
  const load = () => {
    const request = ++authLoad.current
    return api('/auth/me')
      .then((r) => {
        if (request !== authLoad.current) return
        setUser(r.user)
        error('')
      })
      .catch((e) => {
        if (request === authLoad.current) error(e.message)
      })
  }
  useEffect(() => {
    if (loc.pathname === '/attendance') return
    load()
  }, [loc.pathname === '/attendance'])
  useEffect(() => {
    if (!loc.hash) window.scrollTo(0, 0)
  }, [loc.pathname])
  function notify(msg, bad = false) {
    setToast({ msg, bad })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(null), 8000)
  }
  return (
    <AppContext.Provider value={{ user, setUser, setAuthUser, notify, refreshVersion, setRefreshVersion }}>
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
          <Route path="workforce/automation" element={<Legacy to="/app/settings/automation"/>} />
          <Route path="business" element={<Business section="copilot" />} />
          <Route path="cash-flow" element={<Business section="cash" />} />
          <Route path="reports" element={<Business section="reports" />} />
          <Route path="activity" element={<Business section="activity" />} />
          <Route path="settings" element={<Legacy/>}/>
 {['integrations','automation','attendance','owner','reports','account'].map(category=><Route key={category} path={'settings/'+category} element={<Settings key={category} category={category}/>}/>)}
 <Route path="impact" element={<Business section="impact"/>}/>
 <Route path="workforce/assistant" element={<Legacy to="/app/copilot"/>}/>
 <Route path="receivables" element={<Legacy to="/app/invoices"/>}/>
 <Route path="insights" element={<Legacy to="/app/cash-flow"/>}/>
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
