import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import {
  detectFileFormat,
  evaluateBatchRecords,
  extractCsvRecords,
  extractExcelRecords,
  normalizeAmountValue,
  normalizeDateValue,
} from '../backend/ingest.js'

function makeWorkbookBuffer(sheets, bookType = 'xlsx', { date1904 = false } = {}) {
  const wb = XLSX.utils.book_new()
  if (date1904) wb.Workbook = { WBProps: { date1904: true } }
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows)
    XLSX.utils.book_append_sheet(wb, ws, name)
  }
  return XLSX.write(wb, { type: 'buffer', bookType })
}

test('Test A: existing backend CSV header format works cleanly', async () => {
  const csv =
    'number,buyer,email,issued,due,total,opening_paid,currency,notes\n' +
    'INV-A1,Alpha Traders,alpha@example.invalid,2026-01-01,2026-01-15,1500,0,INR,First\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'backend.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated.length, 1)
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[0].number, 'INV-A1')
  assert.equal(evaluated[0].outstanding, '1500.00')
})

test('Test B: human-readable CSV headers map automatically to internal fields', async () => {
  const csv =
    '\uFEFFinvoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount,currency,notes\n' +
    'HR-101,Sunrise Packaging,ap@sunrise.invalid,2026-01-05,2026-01-20,25000,5000,INR,Batch note\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'human.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[0].number, 'HR-101')
  assert.equal(evaluated[0].buyer, 'Sunrise Packaging')
  assert.equal(evaluated[0].email, 'ap@sunrise.invalid')
  assert.equal(evaluated[0].issued, '2026-01-05')
  assert.equal(evaluated[0].due, '2026-01-20')
  assert.equal(evaluated[0].total, '25000.00')
  assert.equal(evaluated[0].opening_paid, '5000.00')
  assert.equal(evaluated[0].outstanding, '20000.00')
})

test('Test C: alternative headers and semicolon CSV normalize correctly', async () => {
  const csv =
    'Invoice No;Customer Name;Email Address;Invoice Date;Due Date;Invoice Total;Amount Paid\r\n' +
    'ALT-007;Mehta Enterprises;mehta@example.invalid;15/01/2026;30/01/2026;₹ 1,00,000.50;INR 0\r\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'alt.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[0].number, 'ALT-007')
  assert.equal(evaluated[0].issued, '2026-01-15')
  assert.equal(evaluated[0].due, '2026-01-30')
  assert.equal(evaluated[0].total, '100000.50')
  assert.equal(evaluated[0].opening_paid, '0.00')
})

test('Test D: multiple empty invoice numbers report missing field, never false duplicate', async () => {
  const csv =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
    ',Buyer One,one@example.invalid,2026-01-01,2026-01-10,1000,0\n' +
    '   ,Buyer Two,two@example.invalid,2026-01-01,2026-01-10,2000,0\n' +
    ',Buyer Three,three@example.invalid,2026-01-01,2026-01-10,3000,0\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'missing-num.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated.length, 3)
  for (const r of evaluated) {
    assert.equal(r.status, 'Needs review')
    assert.equal(r.duplicate, null)
    assert.match(r.errors.number, /Invoice number is missing/)
    assert.ok(!r.issues.some((i) => /Duplicate/i.test(i)))
  }
})

test('Test E: genuine duplicate invoice numbers and conflicts are detected', async () => {
  const csv =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
    'DUP-1,Alpha Co,a@example.invalid,2026-01-01,2026-01-10,1000,0\n' +
    'dup-1,Alpha Co,a@example.invalid,2026-01-01,2026-01-10,1000,0\n' +
    'DUP-1,Other Co,b@example.invalid,2026-01-01,2026-01-10,2000,0\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'dups.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[1].status, 'Duplicate')
  assert.equal(evaluated[1].duplicate.conflict, false)
  assert.equal(evaluated[2].status, 'Duplicate')
  assert.equal(evaluated[2].duplicate.conflict, true)
})

test('Test F: mixed valid and invalid CSV rows keep valid row importable with friendly errors', async () => {
  const csv =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
    'MIX-1,Valid Co,valid@example.invalid,2026-01-01,2026-01-15,4500,500\n' +
    ',,bad-email,2026-02-30,2026-01-01,-10,20\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'mixed.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[1].status, 'Needs review')
  assert.match(evaluated[1].errors.number, /Invoice number is missing/)
  assert.match(evaluated[1].errors.buyer, /Buyer name is missing/)
  assert.match(evaluated[1].errors.email, /Buyer email is invalid/)
  assert.ok(!evaluated[1].issues.some((m) => /expected string, received undefined/i.test(m)))
})

test('Test G: exact decimal paise calculations and opening_paid preservation', async () => {
  const csv =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
    'DEC-1,Decimal Ltd,dec@example.invalid,2026-01-01,2026-01-20,12345.67,2345.12\n'
  const out = await extractCsvRecords(Buffer.from(csv), 'decimals.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].status, 'Ready')
  assert.equal(evaluated[0].total, '12345.67')
  assert.equal(evaluated[0].opening_paid, '2345.12')
  assert.equal(evaluated[0].outstanding, '10000.55')
})

test('Test H & I: Excel XLSX and legacy XLS extraction with serial dates and 1904 mode', async () => {
  const rows = [
    ['Report generated by accounting'],
    ['Invoice No', 'Customer Name', 'Email Address', 'Invoice Date', 'Due Date', 'Invoice Total', 'Amount Paid'],
    ['0042', 'Excel Buyer', 'excel@example.invalid', 46023, 46040, 12345.67, 0],
  ]
  const xlsxBuf = makeWorkbookBuffer({ Invoices: rows }, 'xlsx')
  assert.equal(detectFileFormat(xlsxBuf, 'invoices.xlsx'), 'XLSX')
  const xlsxOut = await extractExcelRecords(xlsxBuf, 'invoices.xlsx', 'fx1', 'XLSX', { allowAI: false })
  const xlsxEval = evaluateBatchRecords(xlsxOut.records, [])
  assert.equal(xlsxEval[0].status, 'Ready')
  assert.equal(xlsxEval[0].number, '0042')
  assert.equal(xlsxEval[0].issued, '2026-01-01')
  assert.equal(xlsxEval[0].due, '2026-01-18')
  assert.equal(xlsxEval[0].worksheet, 'Invoices')
  assert.equal(xlsxEval[0].source_row, 3)

  const xlsBuf = makeWorkbookBuffer({ Sheet1: rows }, 'xls')
  assert.equal(detectFileFormat(xlsBuf, 'legacy.xls'), 'XLS')
  const xlsOut = await extractExcelRecords(xlsBuf, 'legacy.xls', 'fx2', 'XLS', { allowAI: false })
  const xlsEval = evaluateBatchRecords(xlsOut.records, [])
  assert.equal(xlsEval[0].status, 'Ready')
  assert.equal(xlsEval[0].number, '0042')
  assert.equal(xlsEval[0].issued, '2026-01-01')

  // 1904 date system check (44561 in 1904 system = 2026-01-01)
  const buf1904 = makeWorkbookBuffer(
    {
      Invoices: [
        ['number', 'buyer', 'email', 'issued', 'due', 'total', 'opening_paid'],
        ['D1904', 'Mac Co', 'mac@example.invalid', 44561, 44571, 500, 0],
      ],
    },
    'xlsx',
    { date1904: true },
  )
  const out1904 = await extractExcelRecords(buf1904, 'mac.xlsx', 'fx3', 'XLSX', { allowAI: false })
  assert.equal(out1904.records[0].issued, '2026-01-01')
  assert.equal(out1904.records[0].due, '2026-01-11')
})

test('Test J: multi-worksheet workbook ignores Instructions, Summary, Expected Results and Test Cases', async () => {
  const buf = makeWorkbookBuffer(
    {
      Instructions: [['Step 1', 'Upload this workbook'], ['Step 2', 'Check invoices']],
      Invoices: [
        ['invoice_number', 'buyer_name', 'buyer_email', 'invoice_date', 'due_date', 'total_amount', 'paid_amount'],
        ['WB-10', 'Real Buyer', 'real@example.invalid', '2026-01-01', '2026-01-20', 8000, 1000],
        ['', '', '', '', '', 8000, 1000],
      ],
      'Expected Results': [
        ['row', 'invoice_number', 'expected_status'],
        [2, 'WB-10', 'Ready'],
      ],
      'Test Cases': [
        ['case_id', 'description', 'expected'],
        ['TC-1', 'Check workbook import', 'Pass'],
      ],
      Summary: [['Total Invoices', 1], ['Grand Total', 8000]],
    },
    'xlsx',
  )
  const out = await extractExcelRecords(buf, 'multi.xlsx', 'fm1', 'XLSX', { allowAI: false })
  assert.equal(out.records.length, 1)
  assert.equal(out.records[0].number, 'WB-10')
  assert.equal(out.records[0].worksheet, 'Invoices')
  assert.equal(out.skippedSheets.length, 4)
})

test('Test S & edge cases: missing opening_paid, ambiguous dates, outstanding-only column, and format spoofing', async () => {
  const csvMissingPaid =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount\n' +
    'NOPAID-1,Buyer Co,buyer@example.invalid,2026-01-01,2026-01-10,5000\n'
  const out = await extractCsvRecords(Buffer.from(csvMissingPaid), 'nopaid.csv', 'f1', { allowAI: false })
  const evaluated = evaluateBatchRecords(out.records, [])
  assert.equal(evaluated[0].opening_paid, '')
  assert.equal(evaluated[0].opening_paid_confirmed, false)
  assert.equal(evaluated[0].status, 'Needs review')
  assert.match(evaluated[0].errors.opening_paid, /Enter or confirm the amount already paid/)

  const csvOutstandingOnly =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,outstanding_amount\n' +
    'BAL-1,Buyer Co,buyer@example.invalid,2026-01-01,2026-01-10,3000\n'
  const outBal = await extractCsvRecords(Buffer.from(csvOutstandingOnly), 'bal.csv', 'f2', { allowAI: false })
  const evalBal = evaluateBatchRecords(outBal.records, [])
  assert.equal(evalBal[0].total, '')
  assert.match(evalBal[0].errors.total, /Original invoice total is missing/)

  // Ambiguous standalone numeric date is flagged rather than guessed.
  assert.equal(normalizeDateValue('03/04/2026').status, 'ambiguous')
  assert.equal(normalizeDateValue('25/04/2026').value, '2026-04-25')
  assert.equal(normalizeAmountValue('(1,500.00)').status, 'negative')

  // Spoofed extension checks
  assert.throws(() => detectFileFormat(Buffer.from('plain text'), 'fake.pdf'), /not match a valid PDF/)
  assert.throws(() => detectFileFormat(Buffer.from('%PDF-1.4 truncated'), 'bad.pdf'), /corrupted/)
  assert.throws(
    () => detectFileFormat(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image.csv'),
    /not a valid CSV/,
  )

  // Buyer WhatsApp fields normalize cleanly and existing/empty rows default to gmail
  const csvWithWa =
    'invoice_number,buyer_name,buyer_email,buyer_phone,whatsapp_consent,communication_channel,invoice_date,due_date,invoice_total,opening_paid\n' +
    'WA-1,Alpha Traders,alpha@example.invalid,9876543210,yes,WhatsApp,2026-01-01,2026-01-10,5000,0\n' +
    'WA-2,Beta Goods,beta@example.invalid,,,,2026-01-01,2026-01-10,4000,0\n'
  const outWa = await extractCsvRecords(Buffer.from(csvWithWa), 'wa.csv', 'f3', { allowAI: false })
  const evalWa = evaluateBatchRecords(outWa.records, [])
  assert.equal(evalWa[0].phone, '+919876543210')
  assert.equal(evalWa[0].whatsapp_consent, true)
  assert.equal(evalWa[0].preferred_channel, 'whatsapp')
  assert.equal(evalWa[0].status, 'Ready')
  assert.equal(evalWa[1].phone, '')
  assert.equal(evalWa[1].whatsapp_consent, false)
  assert.equal(evalWa[1].preferred_channel, 'gmail')
  assert.equal(evalWa[1].status, 'Ready')

  // Invoice environment defaults strictly to false (Live) unless explicitly marked Test Mode
  const csvWithEnv =
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,invoice_total,opening_paid,environment\n' +
    'ENV-1,Gamma Corp,gamma@example.invalid,2026-01-01,2026-01-10,5000,0,Test\n' +
    'ENV-2,Delta Corp,delta@example.invalid,2026-01-01,2026-01-10,6000,0,\n'
  const outEnv = await extractCsvRecords(Buffer.from(csvWithEnv), 'env.csv', 'f4', { allowAI: false })
  const evalEnv = evaluateBatchRecords(outEnv.records, [])
  assert.equal(evalEnv[0].is_test, true)
  assert.equal(evalEnv[1].is_test, false)
})
