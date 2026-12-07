import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as XLSX from 'xlsx'
import { env, query, pool } from '../backend/db.js'
import { createApp } from '../backend/server.js'
import { samplePDF, sampleRow } from './fixtures.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
// Use a separate local HTTP server, real MySQL, and deterministic offline integration configuration.
env.GEMINI_API_KEY = ''
env.LIVE_EMAIL_ENABLED = 'false'
const server = createApp().listen(0, '127.0.0.1')
await new Promise((ok) => server.once('listening', ok))
const origin = 'http://127.0.0.1:' + server.address().port
env.FRONTEND_URL = origin
const executable =
  process.env.BROWSER_PATH ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(existsSync)
let browser, signupEmail
try {
  browser = await chromium.launch({ executablePath: executable, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await mkdir('test-results', { recursive: true })
  await page.goto(origin)
  await page.getByRole('heading', { name: /Stop chasing payments/ }).waitFor()
  await page.screenshot({ path: 'test-results/landing.png' })
  await page.getByRole('link', { name: 'Get Started Free', exact: true }).first().click()
  signupEmail = randomUUID() + '@example.invalid'
  await page.getByLabel('Full name').fill('Browser Owner')
  await page.getByLabel('Business name').fill('Browser Business')
  await page.getByLabel('Email address').fill(signupEmail)
  await page.locator('input[name=password]').fill('DemoPass32095')
  await page.getByLabel('Confirm password').fill('DemoPass32095')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('heading', { name: 'Welcome, Browser' }).waitFor()

  await page.screenshot({ path: 'test-results/overview.png' })
  await page.getByRole('link', { name: 'Invoices', exact: true }).click()
  await page.getByRole('button', { name: 'Add Invoice' }).click()
  await page.getByRole('heading', { name: 'Upload invoices' }).waitFor()
  await page.getByRole('button', { name: 'Enter invoice manually' }).click()
  await page.getByLabel('Invoice number', { exact: true }).fill('BROWSER-101')
  await page.getByLabel('Buyer company').fill('Browser Fixture')
  await page.getByLabel('Buyer email').fill('fixture@example.invalid')
  await page.getByLabel('Invoice date', { exact: true }).fill('2026-01-01')
  await page.getByLabel('Due date', { exact: true }).fill('2026-01-10')
  await page.getByLabel('Invoice total').fill('1540.95')
  await page.getByLabel('Previously verified paid').fill('0')
  await page.getByLabel('I verified the opening').check()
  await page.getByRole('button', { name: 'Save invoice' }).click()
  await page.getByRole('heading', { name: 'BROWSER-101' }).waitFor()
  await page.getByRole('button', { name: 'Record payment', exact: true }).click()
  await page.getByLabel('Amount received').fill('540.95')
  await page.getByLabel('I verified receipt').check()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await page.getByText('Partially paid', { exact: true }).waitFor()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export evidence' }).click()
  assert.match((await download).suggestedFilename(), /\.pdf$/)
  await page.getByRole('link', { name: 'Inbox', exact: true }).click()
  await page.getByRole('button', { name: /Browser Owner/ }).click()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('heading', { name: 'Workspace settings' }).waitFor()
  await page.getByLabel('Email language').selectOption('Hindi')
  await page.getByRole('button', { name: 'Save settings' }).click()
  await page.getByText('Workspace preferences saved.').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(origin + '/app/overview')
  await page.getByRole('heading', { name: /Welcome,/ }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: 'test-results/mobile-overview.png' })
  await page.goto(origin)
  await page.screenshot({ path: 'test-results/mobile-landing.png' })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(origin + '/app/overview')
  // Test T: complete universal multi-file upload workflow (CSV + XLSX + PDF) -> review -> edit -> import -> verify dashboard & MySQL
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Add Invoice' }).click()
  await page.getByRole('heading', { name: 'Upload invoices' }).waitFor()
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      [
        'Invoice No',
        'Customer Name',
        'Email Address',
        'Invoice Date',
        'Due Date',
        'Invoice Total',
        'Amount Paid',
      ],
      [
        'E2E-XLSX-1',
        'Excel Client',
        'excelclient@example.invalid',
        '2026-01-05',
        '2026-01-20',
        6000,
        1000,
      ],
    ]),
    'Invoices',
  )
  const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const pdfBuffer = await samplePDF({ ...sampleRow(0), number: 'E2E-PDF-1', total: '4000' })
  const csvBuffer = Buffer.from(
    'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
      'E2E-CSV-1,Fixed Buyer,,2026-01-04,2026-01-18,3000,0\n' +
      ',Missing Number Co,miss@example.invalid,2026-01-04,2026-01-18,1200,0\n',
  )
  await page.locator('input[type="file"]').setInputFiles([
    { name: 'batch.csv', mimeType: 'text/csv', buffer: csvBuffer },
    {
      name: 'work.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: xlsxBuffer,
    },
    { name: 'doc.pdf', mimeType: 'application/pdf', buffer: pdfBuffer },
  ])
  await page.getByText('Selected files (3)').waitFor()
  await page.getByText('Invoice number is missing. Please enter the invoice number.').waitFor()
  // Fix missing email on E2E-CSV-1 (row 1) and confirm ₹0 paid on E2E-PDF-1 (row 4)
  await page.getByLabel('Buyer email row 1').fill('fixedbuyer@example.invalid')
  await page.getByLabel('Opening paid row 4').fill('0')
  await page.screenshot({ path: 'test-results/upload-preview.png' })
  await page
    .getByLabel('I verified the opening payment information for all selected invoices.')
    .check()
  await page.getByRole('button', { name: 'Import 3 invoices' }).click()
  await page.getByText('Imported 3 invoices.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Done' }).click()
  await page.getByRole('link', { name: 'Invoices', exact: true }).click()
  await page.getByText('E2E-XLSX-1').waitFor()
  await page.getByText('E2E-CSV-1').waitFor()
  await page.getByText('E2E-PDF-1').waitFor()
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  await page.getByText('₹13,000').first().waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  // Verify delete chat, clear all chats, and delete uploaded invoices workflows in browser
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('link', { name: 'Invoices', exact: true }).click()
  await page.getByRole('link', { name: 'E2E-PDF-1', exact: true }).click()
  await page.getByText('Online payment collection').waitFor()
  await page.getByText('Payment gateway not connected for this workspace.').waitFor()
  const selectedId = Number(new URL(page.url()).pathname.split('/').at(-1))
  await query(
    "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id) SELECT business_id,id,'Incoming','Gmail',email,'Browser fixture','Fixture for conversation deletion',? FROM live_invoice_balances WHERE id=? AND number='E2E-PDF-1'",
    [randomUUID(), selectedId],
  )
  await page.getByRole('link', { name: 'Inbox', exact: true }).click()
  await page.getByRole('button', { name: 'Delete chat' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click()
  await page.getByText('Your invoice conversations appear here.').waitFor()

  // Delete one invoice row, then delete all remaining invoices
  await page.getByRole('link', { name: 'Invoices', exact: true }).click()
  await page.getByRole('button', { name: 'Delete E2E-CSV-1' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete invoice' }).click()
  await page.getByText('Deleted invoice E2E-CSV-1.').waitFor()
  await page.getByRole('button', { name: 'Delete all' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete all' }).click()
  await page.getByText('Your workspace is empty. Add your first invoice to get started.').waitFor()
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  await page.getByText('₹0').first().waitFor()
  await page.getByText('Razorpay recovered:').waitFor()
  await page.getByRole('button', { name: /Account/i }).click()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByText('Online payment collection (Razorpay)').waitFor()
  await page.getByText('Payment gateway not connected', { exact: true }).first().waitFor()
  await page.goto(
    origin +
      '/payment/status?razorpay_payment_id=pay_invalid&razorpay_payment_link_id=plink_invalid&razorpay_payment_link_status=paid&razorpay_signature=bad',
  )
  await page.getByRole('heading', { name: 'Payment verification incomplete' }).waitFor()

  assert.deepEqual(errors, [])
  console.log(
    'Browser PASS: landing, signup, manual invoice, partial payment, evidence download, settings, mobile layout, Razorpay gateway UI, and universal multi-file upload.',
  )
} finally {
  await browser?.close()
  await new Promise((ok) => server.close(ok))
  if (signupEmail) await query('DELETE FROM users WHERE email=?', [signupEmail])
  await pool.end()
}
