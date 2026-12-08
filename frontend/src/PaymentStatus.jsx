import React, { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, AlertTriangle, Clock3, ShieldCheck, XCircle, RefreshCw } from 'lucide-react'
import { inr, day } from './common'

export function PaymentStatus() {
  const [params] = useSearchParams()
  const [state, setState] = useState({ loading: true, data: null, error: '', checking: false })

  useEffect(() => {
    let active = true
    const qs = params.toString()
    const receiptOnly = params.get('receipt') || params.get('token')
    const url =
      receiptOnly && !params.get('razorpay_signature')
        ? '/api/payment-status/receipt?token=' + encodeURIComponent(receiptOnly)
        : '/api/payment-status' + (qs ? '?' + qs : '')

    fetch(url, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok && !body.status) {
          throw new Error(body.error || 'Could not verify payment status with Razorpay.')
        }
        if (active) setState({ loading: false, data: body, error: '', checking: false })
      })
      .catch((err) => {
        if (active) {
          setState({
            loading: false,
            data: null,
            error: err.message || 'Unable to verify payment status right now.',
            checking: false,
          })
        }
      })
    return () => {
      active = false
    }
  }, [params])

  useEffect(() => {
    const d = state.data
    if (!d || d.status !== 'pending' || !d.receiptToken) return
    let active = true
    const pollStatus = async () => {
      try {
        if (active) setState((prev) => ({ ...prev, checking: true }))
        const res = await fetch(
          '/api/payment-status/receipt?token=' + encodeURIComponent(d.receiptToken),
          { cache: 'no-store' },
        )
        const body = await res.json().catch(() => ({}))
        if (!active) return
        if (res.ok && body.status) {
          setState({ loading: false, data: body, error: '', checking: false })
        } else {
          setState((prev) => ({ ...prev, checking: false }))
        }
      } catch {
        if (active) setState((prev) => ({ ...prev, checking: false }))
      }
    }
    const id = setInterval(pollStatus, 3000)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [state.data?.status, state.data?.receiptToken])

  const d = state.data
  const status = d?.status
  const fallbackGuidance = d?.webhookEnabled
    ? 'If your payment was just completed, confirmation reconciles automatically via webhook and Razorpay API polling shortly.'
    : `Automatic Razorpay API verification is active (checks every ${d?.pollingIntervalSeconds || 15} seconds). No sign-in is required.`

  return (
    <main className="status-page">
      <section className="status-card card">
        <div className="split status-head">
          <div className="status-brand">
            <ShieldCheck size={20} />
            <strong>DuesPilot Verified Payment Receipt</strong>
          </div>
          {d?.isTest && <span className="test-tag">Razorpay Test Mode</span>}
        </div>

        <div className="sr-only" role="status" aria-atomic="true">
          {state.loading
            ? 'Verifying payment'
            : status === 'pending'
              ? 'Verification pending. Please do not pay again.'
              : status === 'failed'
                ? 'Payment failed'
                : !d?.verified
                  ? 'Payment verification incomplete'
                  : status === 'refunded'
                    ? 'Payment refunded'
                    : d.isTest ? 'Test payment verified' : 'Payment verified'}
        </div>
        {state.loading ? (
          <div className="status-body">
            <Clock3 size={28} />
            <h1>Verifying payment with Razorpay...</h1>
            <p>Please wait while we confirm your transaction directly with the payment gateway.</p>
          </div>
        ) : status === 'pending' ? (
          <div className="status-body">
            <Clock3 size={30} />
            <h1>Verification pending</h1>
            <p>
              {d?.message ||
                'We are verifying your payment with Razorpay. Please do not pay again.'}
            </p>
            <div className="poll-banner">
              <RefreshCw size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              {state.checking
                ? 'Checking live Razorpay API status...'
                : 'Checking automatically every 3 seconds via Razorpay API.'}
            </div>
            {d && (
              <div className="status-facts">
                <div>
                  <span>Invoice</span>
                  <strong>{d.invoiceNumber || '—'}</strong>
                </div>
                <div>
                  <span>Business</span>
                  <strong>{d.businessName || '—'}</strong>
                </div>
                <div>
                  <span>Payment reference</span>
                  <strong>{d.paymentId || '—'}</strong>
                </div>
                <div>
                  <span>Status</span>
                  <strong>Pending confirmation</strong>
                </div>
              </div>
            )}
          </div>
        ) : status === 'failed' ? (
          <div className="status-body">
            <XCircle size={32} className="err-text" />
            <h1>Payment failed</h1>
            <p>{d?.message || 'Razorpay confirmed this payment attempt did not succeed.'}</p>
            {d?.failureReason && <small className="err-text">{d.failureReason}</small>}
            <div className="status-facts">
              <div>
                <span>Invoice</span>
                <strong>{d?.invoiceNumber || '—'}</strong>
              </div>
              <div>
                <span>Business</span>
                <strong>{d?.businessName || '—'}</strong>
              </div>
              <div>
                <span>Payment reference</span>
                <strong>{d?.paymentId || '—'}</strong>
              </div>
              <div>
                <span>Status</span>
                <strong>Failed</strong>
              </div>
            </div>
          </div>
        ) : state.error || !d?.verified ? (
          <div className="status-body">
            <AlertTriangle size={30} className="err-text" />
            <h1>Payment verification incomplete</h1>
            <p>{state.error || d?.message || 'The payment callback parameters could not be verified.'}</p>
            <small>{fallbackGuidance}</small>
          </div>
        ) : (
          <div className="status-body">
            <CheckCircle2 size={34} className="ok-icon" />
            <h1>
              {status === 'paid'
                ? d.isTest
                  ? 'Test payment verified — invoice settled'
                  : 'Payment verified — invoice settled'
                : status === 'partially_paid'
                  ? d.isTest
                    ? 'Razorpay test payment verified'
                    : 'Partial payment verified'
                  : status === 'refunded'
                    ? 'Payment refunded'
                    : 'Payment verified'}
            </h1>
            <p>
              {d.message ||
                `Your ${d.isTest ? 'Razorpay test payment' : 'payment'} to ${d.businessName} for invoice ${d.invoiceNumber} has been verified.`}
            </p>
            {d.isTest && (
              <div className="poll-banner">
                Razorpay Test Mode transaction — no real money was debited or collected.
              </div>
            )}
            <div className="status-facts">
              <div>
                <span>Invoice reference</span>
                <strong>{d.invoiceNumber}</strong>
              </div>
              <div>
                <span>Business</span>
                <strong>{d.businessName}</strong>
              </div>
              <div>
                <span>{d.isTest ? 'Verified test payment' : 'Verified payment amount'}</span>
                <strong>{inr(d.amountPaid)}</strong>
              </div>
              <div>
                <span>{d.isTest ? 'Remaining test balance' : 'Remaining balance'}</span>
                <strong>{inr(d.remainingBalance)}</strong>
              </div>
              <div>
                <span>Payment reference</span>
                <strong>{d.paymentId}</strong>
              </div>
              <div>
                <span>Payment status</span>
                <strong>
                  {status === 'paid'
                    ? 'Settled'
                    : status === 'partially_paid'
                      ? 'Partially Paid'
                      : status === 'refunded'
                        ? 'Refunded'
                        : 'Verified'}
                </strong>
              </div>
              <div>
                <span>Method</span>
                <strong>{d.method}</strong>
              </div>
              <div>
                <span>Verification date</span>
                <strong>{day(d.paidOn)}</strong>
              </div>
            </div>
            {d.verificationMethod && (
              <small>Verified via {d.verificationMethod}.</small>
            )}
          </div>
        )}

        <div className="status-footer">
          <Link to="/" className="textlink">
            DuesPilot AI
          </Link>
        </div>
      </section>
    </main>
  )
}
