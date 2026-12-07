import React, { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle2, AlertTriangle, Clock3, ShieldCheck } from 'lucide-react'
import { inr, day } from './common'

export function PaymentStatus() {
  const [params] = useSearchParams()
  const [state, setState] = useState({ loading: true, data: null, error: '' })

  useEffect(() => {
    const qs = params.toString()
    fetch('/api/payment-status' + (qs ? '?' + qs : ''))
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok && !body.status) {
          throw new Error(body.error || 'Could not verify payment status.')
        }
        setState({ loading: false, data: body, error: '' })
      })
      .catch((err) => {
        setState({
          loading: false,
          data: null,
          error: err.message || 'Unable to verify payment.',
        })
      })
  }, [params])

  const d = state.data
  return (
    <main className="status-page">
      <section className="status-card card">
        <div className="status-brand">
          <ShieldCheck size={20} />
          <strong>DuesPilot Verified Payment Receipt</strong>
        </div>

        {state.loading ? (
          <div className="status-body">
            <Clock3 size={28} />
            <h1>Verifying payment with Razorpay...</h1>
            <p>Please wait while we confirm your transaction directly with the payment gateway.</p>
          </div>
        ) : state.error || !d?.verified ? (
          <div className="status-body">
            <AlertTriangle size={30} className="err-text" />
            <h1>Payment verification incomplete</h1>
            <p>{state.error || d?.message || 'The payment callback signature could not be verified.'}</p>
            <small>
              If funds were debited from your bank/UPI account, confirmation will reconcile automatically via webhook within a minute.
            </small>
          </div>
        ) : (
          <div className="status-body">
            <CheckCircle2 size={34} className="ok-icon" />
            <h1>
              {d.status === 'paid'
                ? 'Payment received in full'
                : d.status === 'partially_paid'
                  ? 'Partial payment received'
                  : 'Payment verified'}
            </h1>
            <p>
              Thank you for paying <strong>{d.businessName}</strong> for Invoice{' '}
              <strong>{d.invoiceNumber}</strong>.
            </p>
            <div className="status-facts">
              <div>
                <span>Amount paid</span>
                <strong>{inr(d.amountPaid)}</strong>
              </div>
              <div>
                <span>Remaining balance</span>
                <strong>{inr(d.remainingBalance)}</strong>
              </div>
              <div>
                <span>Payment ID</span>
                <strong>{d.paymentId}</strong>
              </div>
              <div>
                <span>Method</span>
                <strong>{d.method}</strong>
              </div>
              <div>
                <span>Date</span>
                <strong>{day(d.paidOn)}</strong>
              </div>
              <div>
                <span>Currency</span>
                <strong>{d.currency || 'INR'}</strong>
              </div>
            </div>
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
