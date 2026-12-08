import React, { useState, useRef, useMemo, useEffect } from 'react'
import {
  FileUp,
  FileSpreadsheet,
  PenLine,
  Download,
  Upload,
  Check,
  X,
  RotateCw,
  Trash2,
  AlertCircle,
  CheckCircle2,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { Modal, Field, Notice, api, inr, localDate, useApp } from './common'

const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_FILES_PER_BATCH = 10
const MAX_BATCH_BYTES = 50 * 1024 * 1024
const ALLOWED_EXT_RE = /\.(pdf|csv|xlsx|xls)$/i

const initial = {
  number: '',
  buyer: '',
  email: '',
  phone: '',
  whatsapp_consent: false,
  preferred_channel: 'gmail',
  issued: '',
  due: '',
  total: '',
  opening_paid: '',
  notes: '',
  is_test: false,
  currency: 'INR',
}

function formatBytes(bytes) {
  if (!bytes) return '0 B'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

function parsePaise(val) {
  const s = String(val ?? '').trim()
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null
  const [r, p = ''] = s.split('.')
  return BigInt(r) * 100n + BigInt(p.padEnd(2, '0'))
}

function formatPaise(paise) {
  return paise / 100n + '.' + String(paise % 100n).padStart(2, '0')
}

function isIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function recomputeClientBatch(rawRecords, existingNumbers = []) {
  const existingSet = new Set(existingNumbers.map((n) => String(n).trim().toLowerCase()).filter(Boolean))
  const seenInBatch = new Map()

  return rawRecords.map((rec) => {
    if (rec.imported) return rec
    const errors = {}
    const number = String(rec.number ?? '').trim()
    const buyer = String(rec.buyer ?? '').trim()
    const email = String(rec.email ?? '').trim().toLowerCase()
    const phone = String(rec.phone ?? '').trim()
    const whatsapp_consent = Boolean(rec.whatsapp_consent)
    const preferred_channel = rec.preferred_channel || 'gmail'
    const issued = String(rec.issued ?? '').trim()
    const due = String(rec.due ?? '').trim()
    const total = String(rec.total ?? '').trim()
    const openingPaid = rec.opening_paid === undefined || rec.opening_paid === null
      ? ''
      : String(rec.opening_paid).trim()
    const currency = String(rec.currency ?? 'INR').trim().toUpperCase() || 'INR'

    if (!number) errors.number = 'Invoice number is missing. Please enter the invoice number.'
    if (!buyer) errors.buyer = "Buyer name is missing. Please enter the customer's name."
    if (!email) errors.email = 'Buyer email is missing. Please enter a valid email address.'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.email = 'Buyer email is invalid. Please enter a valid email address.'
    }
    if (!issued || !isIsoDate(issued)) {
      errors.issued = 'Invoice date is missing or invalid. Enter YYYY-MM-DD.'
    }
    if (!due || !isIsoDate(due)) {
      errors.due = 'Due date is missing or invalid. Enter YYYY-MM-DD.'
    } else if (issued && isIsoDate(issued) && due < issued) {
      errors.due = 'Due date cannot be earlier than the invoice date.'
    }

    const totalCents = parsePaise(total)
    if (totalCents === null || totalCents <= 0n) {
      errors.total = 'Invoice total must be a valid positive rupee amount.'
    }

    const paidCents = openingPaid === '' ? null : parsePaise(openingPaid)
    if (paidCents === null) {
      errors.opening_paid =
        'Enter or confirm the amount already paid. It cannot exceed the invoice total.'
    } else if (totalCents !== null && paidCents > totalCents) {
      errors.opening_paid =
        'Enter or confirm the amount already paid. It cannot exceed the invoice total.'
    }

    if (currency !== 'INR') {
      errors.currency = `Currency "${currency}" is not supported. Only INR invoices are supported.`
    }
    if (preferred_channel !== 'gmail' && (!phone || !whatsapp_consent)) {
      errors.phone = 'WhatsApp number and consent are required for WhatsApp communication.'
    }

    let duplicate = null
    const key = number.toLowerCase()
    if (key) {
      if (existingSet.has(key)) {
        duplicate = {
          type: 'workspace',
          conflict: false,
          message: 'Duplicate invoice: an invoice with this number already exists in your workspace.',
        }
      } else if (seenInBatch.has(key)) {
        const first = seenInBatch.get(key)
        const loc = first.worksheet
          ? `${first.source_file} (${first.worksheet}, row ${first.source_row})`
          : first.source_row
            ? `${first.source_file} (row ${first.source_row})`
            : first.source_file
        duplicate = {
          type: 'batch',
          conflict: false,
          source: loc,
          message: `Duplicate invoice number — this invoice appears more than once in your uploaded files (first seen in ${loc}).`,
        }
      } else {
        seenInBatch.set(key, rec)
      }
    }

    const issues = Object.values(errors)
    if (duplicate) issues.push(duplicate.message)
    const status = duplicate ? 'Duplicate' : issues.length ? 'Needs review' : 'Ready'
    const outstanding =
      totalCents !== null && paidCents !== null && paidCents <= totalCents
        ? formatPaise(totalCents - paidCents)
        : ''

    return {
      ...rec,
      email,
      currency,
      outstanding,
      opening_paid_confirmed: paidCents !== null,
      errors,
      duplicate,
      issues,
      status,
    }
  })
}

function uploadBatchWithProgress(formData, csrfToken, onUploadProgress, onProcessing) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/invoices/upload/preview')
    xhr.setRequestHeader('X-CSRF-Token', csrfToken)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        onUploadProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)))
      }
    }
    xhr.upload.onload = () => onProcessing()
    xhr.onerror = () => reject(Error('Network error while uploading files.'))
    xhr.onload = () => {
      let body = null
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        body = { error: 'Unexpected server response while processing files.' }
      }
      if (xhr.status >= 200 && xhr.status < 300 && !body.error) {
        resolve(body)
      } else {
        reject(Error(body?.error || 'Could not process uploaded files.'))
      }
    }
    xhr.send(formData)
  })
}

function ManualInvoiceForm({ existing, paymentSettings, onBack, onClose, onSaved }) {
  const [v, set] = useState(
      existing
        ? {
            ...existing,
            phone: existing.buyer_phone || existing.phone || '',
            whatsapp_consent: Boolean(existing.whatsapp_consent),
            preferred_channel: existing.preferred_channel || 'gmail',
            is_test: Boolean(existing.is_test),
            currency: 'INR',
          }
        : initial,
    ),
    [confirmed, confirm] = useState(false),
    [busy, wait] = useState(false),
    [error, err] = useState('')
  const [envTouched, setEnvTouched] = useState(false)
  const put = (key, value) => {
    if (key === 'is_test') setEnvTouched(true)
    set((old) => ({ ...old, [key]: value }))
  }

  useEffect(() => {
    if (
      !existing &&
      !envTouched &&
      paymentSettings?.authorized &&
      paymentSettings.mode === 'test' &&
      paymentSettings.defaultInvoiceEnvironment === 'test'
    ) {
      set((old) => (old.is_test ? old : { ...old, is_test: true }))
    }
  }, [existing, envTouched, paymentSettings])

  async function submit(e) {
    e.preventDefault()
    err('')
    wait(true)
    try {
      const result = await api(
        existing ? '/invoices/' + existing.id : '/invoices',
        existing ? 'PATCH' : 'POST',
        {
          ...v,
          phone: v.phone || '',
          whatsapp_consent: Boolean(v.whatsapp_consent),
          preferred_channel: v.preferred_channel || 'gmail',
          is_test: Boolean(v.is_test),
          confirmed,
        },
      )
      await onSaved(result.id || existing?.id)
      onClose()
    } catch (ex) {
      err(ex.message)
    } finally {
      wait(false)
    }
  }

  return (
    <Modal title={existing ? 'Edit invoice' : 'Enter invoice manually'} onClose={onClose}>
      {!existing && onBack && (
        <button type="button" className="btn quiet backlink" onClick={onBack}>
          <ArrowLeft size={15} /> Back to upload invoices
        </button>
      )}
      <form onSubmit={submit}>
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
          <Field label="Buyer WhatsApp number (optional)">
            <input
              type="tel"
              value={v.phone || ''}
              placeholder="+919876543210"
              onChange={(e) => put('phone', e.target.value)}
            />
          </Field>
          <Field label="Communication channel">
            <select
              aria-label="Communication channel"
              value={v.preferred_channel || 'gmail'}
              onChange={(e) => put('preferred_channel', e.target.value)}
            >
              <option value="gmail">Gmail only</option>
              <option value="whatsapp">WhatsApp only</option>
              <option value="both">Gmail and WhatsApp</option>
            </select>
          </Field>
          <Field label="Notes (optional)">
            <textarea
              rows={2}
              value={v.notes || ''}
              onChange={(e) => put('notes', e.target.value)}
            />
          </Field>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={Boolean(v.whatsapp_consent)}
            onChange={(e) => put('whatsapp_consent', e.target.checked)}
          />
          Buyer consented to WhatsApp recovery messages.
        </label>
        {paymentSettings?.authorized && paymentSettings.mode === 'test' && (
          <Notice>
            {v.is_test
              ? 'Creating as a Test Mode invoice (for Razorpay Test checkout only; excluded from live business revenue).'
              : 'Razorpay is configured in Test Mode. Genuine receivables remain Live Business invoices unless you check Test Mode invoice below.'}
          </Notice>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={Boolean(v.is_test)}
            onChange={(e) => put('is_test', e.target.checked)}
          />
          Test Mode invoice (for Razorpay Test Mode checkout only; excluded from live revenue)
        </label>
        <label className="check">
          <input
            type="checkbox"
            required
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          I verified the opening payment information.
        </label>
        <Notice bad>{error}</Notice>
        <div className="form-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !confirmed}>
            {busy ? 'Working…' : 'Save invoice'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function InvoiceForm({ existing, onClose, onSaved }) {
  const { notify } = useApp()
  const [manual, setManual] = useState(Boolean(existing))
  const [paymentSettings, setPaymentSettings] = useState(null)
  const [batchId, setBatchId] = useState('')
  const [files, setFiles] = useState([])
  const [records, setRecords] = useState([])
  const [existingNumbers, setExistingNumbers] = useState([])
  const [filter, setFilter] = useState('All')
  const [expandedId, setExpandedId] = useState('')
  const [batchIsTest, setBatchIsTest] = useState(false)
  const [batchEnvTouched, setBatchEnvTouched] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [importSummary, setImportSummary] = useState(null)
  const [confirmKey, setConfirmKey] = useState(() => crypto.randomUUID())

  useEffect(() => {
    let active = true
    api('/settings')
      .then((s) => {
        if (active && s?.payment) {
          setPaymentSettings(s.payment)
          if (
            !batchEnvTouched &&
            s.payment.mode === 'test' &&
            s.payment.defaultInvoiceEnvironment === 'test'
          ) {
            setBatchIsTest(true)
          }
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [batchEnvTouched])

  const dragDepth = useRef(0)
  const inputRef = useRef(null)
  const selectedSignatures = useRef(new Set())

  const summary = useMemo(
    () => ({
      total_extracted: records.length,
      ready_count: records.filter((r) => !r.imported && r.status === 'Ready').length,
      needs_review_count: records.filter((r) => !r.imported && r.status === 'Needs review').length,
      duplicate_count: records.filter((r) => !r.imported && r.status === 'Duplicate').length,
      failed_files_count: files.filter((f) => f.status === 'Failed').length,
    }),
    [records, files],
  )

  const selectedRows = useMemo(
    () => records.filter((r) => !r.imported && r.selected),
    [records],
  )
  const selectedValid = useMemo(
    () => selectedRows.filter((r) => r.status === 'Ready'),
    [selectedRows],
  )
  const selectedInvalid = useMemo(
    () => selectedRows.filter((r) => r.status !== 'Ready'),
    [selectedRows],
  )

  const filteredRecords = useMemo(() => {
    if (filter === 'Needs review') return records.filter((r) => r.status === 'Needs review')
    if (filter === 'Ready') return records.filter((r) => r.status === 'Ready')
    if (filter === 'Duplicates') return records.filter((r) => r.status === 'Duplicate')
    return records
  }, [records, filter])

  if (existing || manual) {
    return (
      <ManualInvoiceForm
        existing={existing}
        paymentSettings={paymentSettings}
        onBack={existing ? null : () => setManual(false)}
        onClose={onClose}
        onSaved={onSaved}
      />
    )
  }

  async function processSelectedFiles(fileList) {
    const incoming = Array.from(fileList || [])
    if (!incoming.length) return
    setError('')
    setImportSummary(null)

    const validFiles = []
    const rejectedMessages = []
    let runningCount = files.length
    let runningBytes = files.reduce((s, f) => s + (f.size_bytes || 0), 0)

    for (const f of incoming) {
      const sig = `${f.name}::${f.size}::${f.lastModified}`
      if (selectedSignatures.current.has(sig)) {
        rejectedMessages.push(`${f.name}: already selected in this batch.`)
        continue
      }
      if (!ALLOWED_EXT_RE.test(f.name)) {
        rejectedMessages.push(`${f.name}: unsupported format. Choose PDF, CSV, XLSX, or XLS.`)
        continue
      }
      if (f.size === 0) {
        rejectedMessages.push(`${f.name}: file is empty.`)
        continue
      }
      if (f.size > MAX_FILE_BYTES) {
        rejectedMessages.push(`${f.name}: exceeds the 10 MB per-file limit.`)
        continue
      }
      if (runningCount >= MAX_FILES_PER_BATCH) {
        rejectedMessages.push(`Maximum ${MAX_FILES_PER_BATCH} files allowed per upload batch.`)
        continue
      }
      if (runningBytes + f.size > MAX_BATCH_BYTES) {
        rejectedMessages.push(`${f.name}: exceeds the 50 MB total batch size limit.`)
        continue
      }
      runningCount++
      runningBytes += f.size
      selectedSignatures.current.add(sig)
      validFiles.push({ file: f, sig })
    }

    if (rejectedMessages.length) setError(rejectedMessages.join(' '))
    if (!validFiles.length) return

    const tempItems = validFiles.map(({ file, sig }, idx) => {
      const ext = (file.name.split('.').pop() || '').toUpperCase()
      return {
        id: `pending-${Date.now()}-${idx}`,
        name: file.name,
        format: ext,
        size_bytes: file.size,
        status: 'Uploading',
        progress: 0,
        extracted_count: 0,
        warnings: [],
        error: '',
        sig,
      }
    })
    const tempIds = new Set(tempItems.map((t) => t.id))
    setFiles((prev) => [...prev, ...tempItems])
    setBusy(true)

    try {
      const { csrf } = await api('/auth/me')
      const fd = new FormData()
      if (batchId) fd.set('batch_id', batchId)
      for (const { file } of validFiles) fd.append('files', file)

      const response = await uploadBatchWithProgress(
        fd,
        csrf,
        (pct) =>
          setFiles((prev) =>
            prev.map((f) => (tempIds.has(f.id) ? { ...f, status: 'Uploading', progress: pct } : f)),
          ),
        () =>
          setFiles((prev) =>
            prev.map((f) => (tempIds.has(f.id) ? { ...f, status: 'Processing', progress: 100 } : f)),
          ),
      )

      setBatchId(response.batch_id)
      setFiles(response.files)
      setExistingNumbers(response.existing_numbers || [])
      setRecords(response.records)
      setConfirmKey(crypto.randomUUID())
    } catch (ex) {
      for (const { sig } of validFiles) selectedSignatures.current.delete(sig)
      setFiles((prev) => prev.filter((f) => !tempIds.has(f.id)))
      setError(ex.message)
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  async function removeFile(fileEntry) {
    setError('')
    if (fileEntry.sig) selectedSignatures.current.delete(fileEntry.sig)
    if (!batchId || String(fileEntry.id).startsWith('pending-')) {
      setFiles((prev) => prev.filter((f) => f.id !== fileEntry.id))
      return
    }
    setBusy(true)
    try {
      const response = await api(
        `/invoices/upload/batches/${batchId}/files/${fileEntry.id}`,
        'DELETE',
      )
      setFiles(response.files)
      setExistingNumbers(response.existing_numbers || existingNumbers)
      setRecords(response.records)
      for (const sig of Array.from(selectedSignatures.current)) {
        if (sig.startsWith(fileEntry.name + '::' + fileEntry.size_bytes + '::')) {
          selectedSignatures.current.delete(sig)
        }
      }
    } catch (ex) {
      setError(ex.message)
    } finally {
      setBusy(false)
    }
  }

  async function retryFile(fileEntry) {
    if (!batchId) return
    setError('')
    setFiles((prev) =>
      prev.map((f) => (f.id === fileEntry.id ? { ...f, status: 'Processing', error: '' } : f)),
    )
    setBusy(true)
    try {
      const response = await api(
        `/invoices/upload/batches/${batchId}/files/${fileEntry.id}/retry`,
        'POST',
        {},
      )
      setFiles(response.files)
      setExistingNumbers(response.existing_numbers || existingNumbers)
      setRecords(response.records)
    } catch (ex) {
      setFiles((prev) =>
        prev.map((f) => (f.id === fileEntry.id ? { ...f, status: 'Failed', error: ex.message } : f)),
      )
    } finally {
      setBusy(false)
    }
  }

  function updateRecordField(recordId, key, value) {
    setRecords((prev) => {
      const updated = prev.map((r) => {
        if (r.record_id !== recordId) return r
        const next = { ...r, [key]: value }
        if (key === 'opening_paid' && String(value).trim() !== '') {
          next.opening_paid_confirmed = true
        }
        return next
      })
      const evaluated = recomputeClientBatch(updated, existingNumbers)
      return evaluated.map((r) => {
        if (r.record_id === recordId && r.status === 'Ready' && !r.imported) {
          return { ...r, selected: true }
        }
        return r
      })
    })
  }

  function toggleRecordSelected(recordId, checked) {
    setRecords((prev) =>
      prev.map((r) => (r.record_id === recordId ? { ...r, selected: checked } : r)),
    )
  }

  function removeRecord(recordId) {
    setRecords((prev) => recomputeClientBatch(prev.filter((r) => r.record_id !== recordId), existingNumbers))
  }

  async function handleConfirmImport(e) {
    e.preventDefault()
    setError('')
    if (!selectedRows.length) {
      setError('Select at least one valid invoice to import.')
      return
    }
    if (selectedInvalid.length) {
      setError('Fix or uncheck selected rows that need review before importing.')
      return
    }
    setBusy(true)
    try {
      const payload = {
        batch_id: batchId,
        request_key: confirmKey,
        is_test: Boolean(batchIsTest),
        confirmed: true,
        rows: selectedValid.map((r) => ({
          record_id: r.record_id,
          number: r.number,
          buyer: r.buyer,
          email: r.email,
          phone: r.phone || '',
          whatsapp_consent: Boolean(r.whatsapp_consent),
          preferred_channel: r.preferred_channel || 'gmail',
          issued: r.issued,
          due: r.due,
          total: r.total,
          opening_paid: r.opening_paid,
          currency: r.currency || 'INR',
          notes: r.notes || '',
          is_test: r.is_test !== undefined ? Boolean(r.is_test) || Boolean(batchIsTest) : Boolean(batchIsTest),
          confirmed: true,
        })),
      }
      const res = await api('/invoices/upload/confirm', 'POST', payload)
      await onSaved()
      const msg =
        `Imported ${res.imported_count} ${res.imported_count === 1 ? 'invoice' : 'invoices'}.` +
        (res.skipped_duplicates ? ` Skipped ${res.skipped_duplicates} duplicate(s).` : '')
      notify(msg)

      if (res.remaining_attention_count === 0) {
        onClose()
      } else {
        const importedIdsSet = new Set(selectedValid.map((r) => r.record_id))
        setRecords((prev) =>
          prev.map((r) =>
            importedIdsSet.has(r.record_id)
              ? { ...r, imported: true, selected: false, status: 'Imported' }
              : r,
          ),
        )
        setConfirmed(false)
        setConfirmKey(crypto.randomUUID())
        setImportSummary(
          `${msg} ${res.remaining_attention_count} remaining record(s) still require review or can be closed.`,
        )
      }
    } catch (ex) {
      setError(ex.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Upload invoices"
      className={records.length ? 'upload-dialog wide' : 'upload-dialog'}
      onClose={onClose}
    >
      <p className="upload-desc">
        Upload one or multiple invoices. DuesPilot will automatically extract and organize your
        invoice details.
      </p>

      <div
        role="button"
        tabIndex={0}
        aria-label="Drag and drop invoice files or browse"
        className={'dropzone ' + (dragActive ? 'active ' : '') + (records.length ? 'compact' : '')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            inputRef.current?.click()
          }
        }}
        onDragEnter={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepth.current++
          setDragActive(true)
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDragActive(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          dragDepth.current = 0
          setDragActive(false)
          if (!busy) processSelectedFiles(e.dataTransfer?.files)
        }}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.csv,.xlsx,.xls"
          className="sr-only"
          disabled={busy}
          onChange={(e) => processSelectedFiles(e.target.files)}
        />
        <div className="drop-icon">
          <Upload size={24} />
        </div>
        <strong>Drag &amp; drop your files here</strong>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          Browse files
        </button>
        <small>
          Supported formats: PDF, CSV, XLSX, XLS · Multiple files supported · Up to 10 MB per file
          (max 10 files, 50 MB total)
        </small>
      </div>

      <div className="upload-secondary">
        <button
          type="button"
          className="text-action"
          disabled={busy}
          onClick={() => setManual(true)}
        >
          <PenLine size={14} /> Enter invoice manually
        </button>
        <div className="template-links">
          <a href="/samples/invoices.csv" download>
            <Download size={13} /> Download CSV template
          </a>
          <a href="/samples/sample-invoice.pdf" download>
            <Download size={13} /> Sample PDF
          </a>
        </div>
      </div>

      <Notice bad>{error}</Notice>
      <Notice>{importSummary}</Notice>

      {files.length > 0 && (
        <section className="file-queue" aria-label="Selected files">
          <div className="split">
            <strong>Selected files ({files.length})</strong>
            <small>{formatBytes(files.reduce((s, f) => s + (f.size_bytes || 0), 0))}</small>
          </div>
          <div className="queue-list">
            {files.map((f) => (
              <div className="queue-item" key={f.id}>
                <div className="queue-main">
                  {f.format === 'PDF' ? <FileUp size={16} /> : <FileSpreadsheet size={16} />}
                  <div className="queue-meta">
                    <span className="queue-name">{f.name}</span>
                    <small>
                      {f.format} · {formatBytes(f.size_bytes)}
                      {f.extracted_count > 0
                        ? ` · ${f.extracted_count} ${f.extracted_count === 1 ? 'invoice' : 'invoices'}`
                        : ''}
                    </small>
                    {f.warnings?.map((w, i) => (
                      <small className="warn-text" key={i}>
                        {w}
                      </small>
                    ))}
                    {f.error && <small className="err-text">{f.error}</small>}
                  </div>
                </div>
                <div className="queue-actions">
                  <span
                    className={
                      'badge ' +
                      (f.status === 'Failed'
                        ? 'rose'
                        : f.status === 'Extracted'
                          ? 'mint'
                          : f.status === 'Needs review'
                            ? 'amber'
                            : 'neutral')
                    }
                  >
                    {f.status === 'Uploading' ? `Uploading ${f.progress ?? 0}%` : f.status}
                  </span>
                  {f.status === 'Failed' && f.retryable && (
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={busy}
                      onClick={() => retryFile(f)}
                    >
                      <RotateCw size={14} /> Retry
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon"
                    aria-label={'Remove ' + f.name}
                    disabled={busy}
                    onClick={() => removeFile(f)}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {records.length > 0 && (
        <form onSubmit={handleConfirmImport} className="batch-review">
          <div className="batch-summary">
            <span>
              <strong>{summary.total_extracted}</strong> extracted
            </span>
            <span className="ok">
              <strong>{summary.ready_count}</strong> ready to import
            </span>
            <span className="warn">
              <strong>{summary.needs_review_count}</strong> needs review
            </span>
            <span className="dup">
              <strong>{summary.duplicate_count}</strong> duplicates
            </span>
            {summary.failed_files_count > 0 && (
              <span className="bad-pill">
                <strong>{summary.failed_files_count}</strong> failed files
              </span>
            )}
          </div>

          <div className="review-toolbar">
            <div className="filter-pills">
              {['All', 'Needs review', 'Ready', 'Duplicates'].map((name) => (
                <button
                  type="button"
                  key={name}
                  className={filter === name ? 'sel' : ''}
                  onClick={() => setFilter(name)}
                >
                  {name}
                </button>
              ))}
            </div>
            <div className="buttons">
              <button
                type="button"
                className="btn quiet"
                onClick={() =>
                  setRecords((prev) =>
                    prev.map((r) => (r.imported ? r : { ...r, selected: r.status === 'Ready' })),
                  )
                }
              >
                Select ready
              </button>
              <button
                type="button"
                className="btn quiet"
                onClick={() =>
                  setRecords((prev) => prev.map((r) => (r.imported ? r : { ...r, selected: false })))
                }
              >
                Deselect all
              </button>
            </div>
          </div>

          <div className="scrolltable preview-scroll">
            <table className="preview-table">
              <thead>
                <tr>
                  <th aria-label="Select" />
                  <th>Invoice #</th>
                  <th>Buyer</th>
                  <th>Buyer email</th>
                  <th>Issue date</th>
                  <th>Due date</th>
                  <th>Total (₹)</th>
                  <th>Paid (₹)</th>
                  <th>Outstanding</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filteredRecords.map((r, idx) => {
                  const open = expandedId === r.record_id
                  const sourceLabel = r.worksheet
                    ? `${r.source_file} · ${r.worksheet} · Row ${r.source_row}`
                    : r.source_row
                      ? `${r.source_file} · Row ${r.source_row}`
                      : r.source_file
                  return (
                    <React.Fragment key={r.record_id}>
                      <tr className={r.imported ? 'row-imported' : r.status !== 'Ready' ? 'row-flag' : ''}>
                        <td data-label="Select">
                          <input
                            type="checkbox"
                            aria-label={'Select invoice ' + (r.number || idx + 1)}
                            disabled={r.imported || busy}
                            checked={Boolean(r.selected)}
                            onChange={(e) => toggleRecordSelected(r.record_id, e.target.checked)}
                          />
                        </td>
                        <td data-label="Invoice #">
                          <input
                            aria-label={`Invoice number row ${idx + 1}`}
                            value={r.number}
                            disabled={r.imported}
                            className={r.errors?.number || r.duplicate ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'number', e.target.value)}
                          />
                        </td>
                        <td data-label="Buyer">
                          <input
                            aria-label={`Buyer row ${idx + 1}`}
                            value={r.buyer}
                            disabled={r.imported}
                            className={r.errors?.buyer ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'buyer', e.target.value)}
                          />
                        </td>
                        <td data-label="Buyer email">
                          <input
                            type="email"
                            aria-label={`Buyer email row ${idx + 1}`}
                            value={r.email}
                            disabled={r.imported}
                            className={r.errors?.email ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'email', e.target.value)}
                          />
                        </td>
                        <td data-label="Issue date">
                          <input
                            type="date"
                            aria-label={`Issue date row ${idx + 1}`}
                            value={r.issued}
                            disabled={r.imported}
                            className={r.errors?.issued ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'issued', e.target.value)}
                          />
                        </td>
                        <td data-label="Due date">
                          <input
                            type="date"
                            aria-label={`Due date row ${idx + 1}`}
                            value={r.due}
                            disabled={r.imported}
                            className={r.errors?.due ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'due', e.target.value)}
                          />
                        </td>
                        <td data-label="Total (₹)">
                          <input
                            aria-label={`Total amount row ${idx + 1}`}
                            value={r.total}
                            disabled={r.imported}
                            className={r.errors?.total ? 'input-err' : ''}
                            onChange={(e) => updateRecordField(r.record_id, 'total', e.target.value)}
                          />
                        </td>
                        <td data-label="Paid (₹)">
                          <div className="paid-cell">
                            <input
                              aria-label={`Opening paid row ${idx + 1}`}
                              value={r.opening_paid}
                              placeholder="Confirm ₹"
                              disabled={r.imported}
                              className={r.errors?.opening_paid ? 'input-err' : ''}
                              onChange={(e) =>
                                updateRecordField(r.record_id, 'opening_paid', e.target.value)
                              }
                            />
                            {!r.imported && r.opening_paid === '' && (
                              <button
                                type="button"
                                className="chip-btn"
                                onClick={() => updateRecordField(r.record_id, 'opening_paid', '0')}
                              >
                                ₹0
                              </button>
                            )}
                          </div>
                        </td>
                        <td data-label="Outstanding">
                          <strong>{r.outstanding !== '' ? inr(r.outstanding) : '—'}</strong>
                        </td>
                        <td data-label="Source">
                          <small className="source-cell">{sourceLabel}</small>
                        </td>
                        <td data-label="Status">
                          <span
                            className={
                              'badge ' +
                              (r.imported || r.status === 'Ready'
                                ? 'mint'
                                : r.status === 'Duplicate'
                                  ? 'rose'
                                  : 'amber')
                            }
                          >
                            {r.imported ? (
                              <>
                                <CheckCircle2 size={12} /> Imported
                              </>
                            ) : r.status === 'Ready' ? (
                              'Ready'
                            ) : (
                              <>
                                <AlertCircle size={12} /> {r.status}
                              </>
                            )}
                          </span>
                        </td>
                        <td data-label="Actions" className="row-actions">
                          <button
                            type="button"
                            className="icon"
                            aria-label={(open ? 'Hide details ' : 'Edit details ') + (r.number || idx + 1)}
                            onClick={() => setExpandedId(open ? '' : r.record_id)}
                          >
                            {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                          </button>
                          {!r.imported && (
                            <button
                              type="button"
                              className="icon"
                              aria-label={'Remove row ' + (r.number || idx + 1)}
                              onClick={() => removeRecord(r.record_id)}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </td>
                      </tr>
                      {(open || (r.issues?.length > 0 && !r.imported)) && (
                        <tr className="row-detail">
                          <td colSpan={12}>
                            <div className="detail-drawer">
                              {r.issues?.length > 0 && (
                                <div className="issue-list">
                                  {r.issues.map((msg, mIdx) => (
                                    <span key={mIdx}>{msg}</span>
                                  ))}
                                </div>
                              )}
                              {open && (
                                <div className="drawer-extra">
                                  <Field label="WhatsApp phone">
                                    <input
                                      placeholder="+919876543210"
                                      value={r.phone || ''}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(r.record_id, 'phone', e.target.value)
                                      }
                                    />
                                  </Field>
                                  <Field label="Channel">
                                    <select
                                      value={r.preferred_channel || 'gmail'}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(
                                          r.record_id,
                                          'preferred_channel',
                                          e.target.value,
                                        )
                                      }
                                    >
                                      <option value="gmail">Gmail only</option>
                                      <option value="whatsapp">WhatsApp only</option>
                                      <option value="both">Gmail and WhatsApp</option>
                                    </select>
                                  </Field>
                                  <Field label="WhatsApp consent">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(r.whatsapp_consent)}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(
                                          r.record_id,
                                          'whatsapp_consent',
                                          e.target.checked,
                                        )
                                      }
                                    />
                                  </Field>
                                  <Field label="Notes">
                                    <input
                                      value={r.notes || ''}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(r.record_id, 'notes', e.target.value)
                                      }
                                    />
                                  </Field>
                                  <Field label="Currency">
                                    <input
                                      value={r.currency || 'INR'}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(r.record_id, 'currency', e.target.value)
                                      }
                                    />
                                  </Field>
                                  <Field label="Test Mode invoice">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(r.is_test || batchIsTest)}
                                      disabled={r.imported}
                                      onChange={(e) =>
                                        updateRecordField(r.record_id, 'is_test', e.target.checked)
                                      }
                                    />
                                  </Field>
                                  {r.document_id && (
                                    <small className="pdf-attached">
                                      Original PDF attached ({r.source_file})
                                    </small>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          {paymentSettings?.authorized && paymentSettings.mode === 'test' && !batchIsTest && (
            <Notice>
              Razorpay is currently configured in Test Mode. Imported invoices stay Live Business
              invoices unless you check <strong>Mark selected invoices as Test Mode</strong> below.
            </Notice>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={batchIsTest}
              onChange={(e) => {
                setBatchEnvTouched(true)
                setBatchIsTest(e.target.checked)
              }}
            />
            Mark selected invoice(s) as Test Mode (for Razorpay Test Mode checkout only; excluded from live revenue)
          </label>
          <label className="check">
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            I verified the opening payment information for all selected invoices.
          </label>
          {selectedInvalid.length > 0 && (
            <Notice bad>
              Fix or uncheck {selectedInvalid.length} selected{' '}
              {selectedInvalid.length === 1 ? 'record' : 'records'} requiring review before
              importing.
            </Notice>
          )}
          <div className="form-actions">
            <button type="button" onClick={onClose} disabled={busy}>
              {importSummary ? 'Done' : 'Cancel'}
            </button>
            <button
              className="btn primary"
              disabled={
                busy ||
                !confirmed ||
                selectedValid.length === 0 ||
                selectedInvalid.length > 0
              }
            >
              <Check size={16} />
              {busy
                ? 'Importing…'
                : `Import ${selectedValid.length} ${selectedValid.length === 1 ? 'invoice' : 'invoices'}`}
            </button>
          </div>
        </form>
      )}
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
