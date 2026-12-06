import React, { useState } from 'react'
import { FileUp, FileSpreadsheet, PenLine, Download, Upload, Check } from 'lucide-react'
import { Modal, Field, Notice, api, inr, localDate } from './common'
const initial = {
  number: '',
  buyer: '',
  email: '',
  issued: '',
  due: '',
  total: '',
  opening_paid: '',
  notes: '',
  currency: 'INR',
}
export function InvoiceForm({ existing, onClose, onSaved }) {
  const [tab, setTab] = useState('Manual'),
    [v, set] = useState(existing ? { ...existing, currency: 'INR' } : initial),
    [confirmed, confirm] = useState(false),
    [rows, setRows] = useState(null),
    [busy, wait] = useState(false),
    [error, err] = useState(''),
    [note, info] = useState('')
  const put = (key, value) => set((old) => ({ ...old, [key]: value }))
  const run = async (fn) => {
    err('')
    wait(true)
    try {
      await fn()
    } catch (e) {
      err(e.message)
    } finally {
      wait(false)
    }
  }
  function switchTab(t) {
    setTab(t)
    setRows(null)
    err('')
    info('')
    confirm(false)
    set(initial)
  }
  async function select(f) {
    if (!f) return
    await run(async () => {
      const fd = new FormData()
      fd.set('file', f)
      if (tab === 'CSV') {
        const out = await api('/invoices/import', 'POST', fd)
        setRows(out.preview)
      } else {
        const out = await api('/invoices/extract', 'POST', fd)
        set({ ...initial, ...out.values, document_id: out.document_id })
        info(out.notice)
        confirm(false)
      }
    })
  }
  async function submit(e) {
    e.preventDefault()
    await run(async () => {
      let result
      if (tab === 'CSV') {
        result = await api('/invoices/import', 'POST', {
          confirmed,
          rows: rows.filter((r) => !r.error).map((r) => ({ ...r.row, confirmed })),
        })
      } else
        result = await api(
          existing ? '/invoices/' + existing.id : '/invoices',
          existing ? 'PATCH' : 'POST',
          { ...v, confirmed },
        )
      await onSaved(result.id || existing?.id)
      onClose()
    })
  }
  return (
    <Modal title={existing ? 'Edit invoice' : 'Add invoice'} onClose={onClose}>
      {!existing && (
        <div className="tabs">
          {[
            [PenLine, 'Manual'],
            [FileUp, 'PDF'],
            [FileSpreadsheet, 'CSV'],
          ].map(([Icon, t]) => (
            <button
              type="button"
              key={t}
              disabled={busy}
              className={tab === t ? 'sel' : ''}
              onClick={() => switchTab(t)}
            >
              <Icon size={16} />
              {t === 'Manual' ? 'Manual entry' : t + ' import'}
            </button>
          ))}
        </div>
      )}
      <form onSubmit={submit}>
        {tab !== 'Manual' && (
          <div className="uploadbox">
            <Upload size={22} />
            <Field
              label={
                tab === 'CSV' ? 'Choose a CSV to preview' : 'Choose an invoice PDF (up to 10 MB)'
              }
            >
              <input
                type="file"
                accept={tab === 'CSV' ? '.csv' : '.pdf'}
                disabled={busy}
                onChange={(e) => select(e.target.files[0])}
              />
            </Field>
            <a
              href={tab === 'CSV' ? '/samples/invoices.csv' : '/samples/sample-invoice.pdf'}
              download
            >
              <Download size={14} /> Download {tab === 'CSV' ? 'CSV template' : 'sample invoice'}
            </a>
          </div>
        )}
        <Notice>{note}</Notice>
        {tab === 'CSV' ? (
          rows && (
            <div className="csv-preview">
              {rows.map((r) => (
                <div className="listrow" key={r.index}>
                  <strong>
                    Row {r.index} · {r.row.number}
                  </strong>
                  <span>{r.error || 'Ready to import'}</span>
                </div>
              ))}
            </div>
          )
        ) : (
          <div className="formgrid">
            {[
              ['number', 'Invoice number', 'text'],
              ['buyer', 'Buyer company', 'text'],
              ['email', 'Buyer email', 'email'],
              ['currency', 'Currency', 'text'],
              ['issued', 'Invoice date', 'date'],
              ['due', 'Due date', 'date'],
              ['total', 'Invoice total (₹)', 'number'],
              ['opening_paid', 'Previously verified paid (₹)', 'number'],
            ].map(([key, label, type]) => (
              <Field
                label={label}
                key={key}
                type={type}
                value={v[key] ?? ''}
                readOnly={key === 'currency' && v.currency === 'INR'}
                onChange={(e) => put(key, e.target.value)}
                required
                step={type === 'number' ? '.01' : undefined}
                min={
                  type === 'number'
                    ? key === 'total'
                      ? '.01'
                      : '0'
                    : key === 'due'
                      ? v.issued
                      : undefined
                }
                max={key === 'opening_paid' ? v.total : undefined}
              />
            ))}
            <Field label="Notes (optional)">
              <textarea
                rows={2}
                value={v.notes || ''}
                onChange={(e) => put('notes', e.target.value)}
              />
            </Field>
          </div>
        )}
        <label className="check">
          <input
            type="checkbox"
            required
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          I verified the opening payment information{tab === 'CSV' ? ' for all valid rows' : ''}.
        </label>
        <Notice bad>{error}</Notice>
        <div className="form-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={
              busy ||
              !confirmed ||
              (tab === 'CSV' && !rows?.some((r) => !r.error)) ||
              (tab === 'PDF' && !v.document_id)
            }
          >
            {busy ? 'Working…' : tab === 'CSV' ? 'Import valid rows' : 'Save invoice'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
export function PaymentForm({ invoice: i, onClose, onSaved }) {
  const [busy, wait] = useState(false),
    [error, err] = useState(''),
    [key] = useState(() => crypto.randomUUID())
  async function submit(e) {
    e.preventDefault()
    const fd = new FormData(e.currentTarget)
    fd.set('confirmed', 'true')
    fd.set('request_key', key)
    if (!fd.get('file')?.size) fd.delete('file')
    wait(true)
    try {
      await api('/invoices/' + i.id + '/payments', 'POST', fd)
      await onSaved()
      onClose()
    } catch (e) {
      err(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal title="Record verified payment" onClose={onClose}>
      <p>
        {i.number} · {inr(i.outstanding)} outstanding
      </p>
      <form onSubmit={submit}>
        <div className="formgrid">
          <Field
            label="Amount received (₹)"
            type="number"
            name="amount"
            required
            min=".01"
            step=".01"
            max={i.outstanding}
          />
          <Field
            label="Payment date"
            type="date"
            name="paid_on"
            defaultValue={localDate()}
            max={localDate()}
            required
          />
          <Field label="Payment method">
            <select name="method">
              {['Bank transfer', 'UPI', 'Cheque', 'Cash', 'Other'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </Field>
          <Field label="Transaction reference (optional)" name="reference" maxLength={120} />
        </div>
        <Field label="Receipt (optional)" name="file" type="file" accept=".pdf,.png,.jpg,.jpeg" />
        <label className="check">
          <input type="checkbox" required />I verified receipt in the seller’s payment records.
        </label>
        <Notice bad>{error}</Notice>
        <div className="form-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            <Check size={16} />
            {busy ? 'Recording…' : 'Record payment'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
