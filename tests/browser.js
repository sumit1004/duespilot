import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import * as XLSX from 'xlsx'
import { env, query, pool } from '../backend/db.js'
import { createApp } from '../backend/server.js'
import { setRazorpayClientFactory } from '../backend/razorpay.js'
import { samplePDF, sampleRow } from './fixtures.js'
import { auditPage, observeRequests } from './accessibility.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
// Use a separate local HTTP server, real MySQL, and deterministic offline integration configuration.
env.GEMINI_API_KEY = ''
env.LIVE_EMAIL_ENABLED = 'false'
// First signup in an empty schema gets ID 1, also the default merchant ID.
env.RAZORPAY_ENABLED = 'false'
env.RAZORPAY_WORKSPACE_ID = '2147483647'
env.RAZORPAY_EXPECTED_ACCOUNT_ID = ''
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
let browser, signupEmail, demoContext, demoPeerContext
try {
  browser = await chromium.launch({ executablePath: executable, headless: true })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  const errors = []
  observeRequests(page, errors)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const capture = process.env.CAPTURE_TEST_IMAGES === 'true'
  if (capture) await mkdir('test-results', { recursive: true })
  await page.goto(origin)
  await page.getByRole('heading', { name: /Stop chasing payments/ }).waitFor()
  if (capture) await page.screenshot({ path: 'test-results/landing.png' })

  // Focused Demo Mode journey: entry, isolated peer, workflow, Copilot, reports, reset and exit.
  demoContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const demoPage = await demoContext.newPage()
  observeRequests(demoPage, errors)
  demoPage.on('pageerror', (e) => errors.push(e.message))
  demoPage.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await demoPage.goto(origin)
  const entryResponse = demoPage.waitForResponse((response) => response.url().endsWith('/api/demo/enter') && response.request().method() === 'POST')
  await demoPage.getByRole('button', { name: 'Explore Demo' }).first().click()
  const entry = await entryResponse
  const entryBody = await entry.json().catch(() => ({}))
  assert.equal(entry.status(), 200, `Demo entry failed: HTTP ${entry.status()} ${String(entryBody.error || '').slice(0, 180)} URL=${demoPage.url()}`)
  assert.equal(entryBody.user?.demo, true, `Demo entry returned no authorized demo profile at ${demoPage.url()}`)
  const authProfileResponse = await demoPage.request.get(origin + '/api/auth/me')
  assert.equal(authProfileResponse.status(), 200)
  const authProfile = await authProfileResponse.json()
  assert.equal(authProfile.user?.demo, true, `Demo cookie was not recognized at ${demoPage.url()}`)
  try {
    await demoPage.getByRole('heading', { name: /Welcome, Demo/ }).waitFor()
  } catch (error) {
    const visible = await demoPage.locator('[role="alert"], .notice.bad').allTextContents()
    throw new Error(`Demo dashboard navigation failed at ${demoPage.url()}: ${visible.join(' | ').slice(0, 300)}; ${error.message}`, { cause: error })
  }
  await demoPage.getByRole('status').getByText('Demo Mode — Sample data. No real messages or payments.').waitFor()
  const demoBeforeResponse = await demoPage.request.get(origin + '/api/invoices')
  assert.equal(demoBeforeResponse.status(), 200)
  const demoBefore = await demoBeforeResponse.json()
  assert.equal(demoBefore.length, 9)
  await demoPage.getByRole('link', { name: 'Workforce', exact: true }).click()
  await demoPage.getByRole('heading', { name: 'Workers', exact: true }).waitFor()
  assert.equal(await demoPage.getByRole('row').count(), 7)
  const demoBeforeOutstanding = demoBefore.find((row) => row.number === 'HD-INV-003').outstanding
  demoPeerContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const demoPeerPage = await demoPeerContext.newPage()
  await demoPeerPage.goto(origin)
  const peerEntryResponse = demoPeerPage.waitForResponse((response) => response.url().endsWith('/api/demo/enter') && response.request().method() === 'POST')
  await demoPeerPage.getByRole('button', { name: 'Explore Demo' }).first().click()
  assert.equal((await peerEntryResponse).status(), 200)
  await demoPeerPage.getByRole('heading', { name: /Welcome, Demo/ }).waitFor()
  const [demoIdentityResponse, peerIdentityResponse] = await Promise.all([
    demoPage.request.get(origin + '/api/auth/me'),
    demoPeerPage.request.get(origin + '/api/auth/me'),
  ])
  assert.equal(demoIdentityResponse.status(), 200)
  assert.equal(peerIdentityResponse.status(), 200)
  const [demoIdentity, peerIdentity] = await Promise.all([
    demoIdentityResponse.json(),
    peerIdentityResponse.json(),
  ])
  assert.notEqual(demoIdentity.user.business_id, peerIdentity.user.business_id)
  const workflowResponse = demoPage.waitForResponse((response) => response.url().endsWith('/api/demo/workflow'))
  await demoPage.getByRole('status').getByRole('button', { name: 'Run Demo Workflow' }).click()
  assert.equal((await workflowResponse).status(), 200)
  const demoAfterResponse = await demoPage.request.get(origin + '/api/invoices')
  assert.equal(demoAfterResponse.status(), 200)
  const demoAfter = await demoAfterResponse.json()
  assert.equal(demoAfter.find((row) => row.number === 'HD-INV-003').outstanding, '2950.00')
  assert.notEqual(demoBeforeOutstanding, '2950.00')
  await demoPage.getByRole('link', { name: 'Receivables', exact: true }).click()
  const workflowRow = demoPage.getByRole('row').filter({ hasText: 'HD-INV-003' })
  await workflowRow.getByText('₹2,950').waitFor()
  await demoPage.getByRole('link', { name: 'AI Copilot', exact: true }).click()
  await demoPage.getByRole('button', { name: 'Show pending invoices', exact: true }).click()
  await demoPage.getByText(/pending invoices/i).first().waitFor()
  await demoPage.getByRole('link', { name: 'Business Insights', exact: true }).click()
  await demoPage.locator('.dp-tabs').getByRole('link', { name: 'Reports', exact: true }).click()
  await demoPage.getByRole('heading', { name: 'Daily Business Report', exact: true }).waitFor()
  const demoBeforeReset = demoIdentity.user.business_id
  await demoPage.getByRole('status').getByRole('button', { name: 'Reset Demo' }).click()
  await demoPage.getByRole('heading', { name: /Welcome, Demo/ }).waitFor()
  const demoAfterResetResponse = await demoPage.request.get(origin + '/api/auth/me')
  assert.equal(demoAfterResetResponse.status(), 200)
  const demoAfterReset = await demoAfterResetResponse.json()
  assert.notEqual(demoBeforeReset, demoAfterReset.user.business_id)
  const exitResponse = demoPage.waitForResponse((response) => response.url().endsWith('/api/demo/exit') && response.request().method() === 'POST')
  const exitNavigation = demoPage.waitForURL(origin + '/', { waitUntil: 'domcontentloaded' })
  await demoPage.getByRole('status').getByRole('button', { name: 'Exit Demo' }).click()
  const exit = await exitResponse
  const exitBody = await exit.json().catch(() => ({}))
  assert.equal(exit.status(), 200, `Demo exit failed: HTTP ${exit.status()} ${String(exitBody.error || '').slice(0, 180)} URL=${demoPage.url()}`)
  assert.equal(exitBody.ok, true, `Demo exit returned no success confirmation at ${demoPage.url()}`)
  await exitNavigation
  await demoPage.waitForLoadState('domcontentloaded')
  const authAfterExitResponse = await demoPage.request.get(origin + '/api/auth/me')
  assert.equal(authAfterExitResponse.status(), 200)
  const authAfterExit = await authAfterExitResponse.json()
  assert.equal(authAfterExit.user, null, `Anonymous demo exit restored an unexpected profile at ${demoPage.url()}`)
  const protectedAfterExit = await demoPage.request.get(origin + '/api/invoices')
  assert.ok([401, 403].includes(protectedAfterExit.status()), `Demo records remained accessible after exit: HTTP ${protectedAfterExit.status()}`)
  try {
    await demoPage.getByRole('heading', { name: /Stop chasing payments/ }).waitFor()
  } catch (error) {
    const visible = await demoPage.locator('[role="alert"], .notice.bad').allTextContents()
    throw new Error(`Demo exit navigation failed: HTTP ${exit.status()} URL=${demoPage.url()} visible=${visible.join(' | ').slice(0, 300)}; ${error.message}`, { cause: error })
  }
  assert.equal(new URL(demoPage.url()).pathname, '/')
  assert.equal(await demoPage.getByText('Demo Mode — Sample data. No real messages or payments.').count(), 0)
  const peerAfterExit = await demoPeerPage.request.get(origin + '/api/auth/me')
  assert.equal(peerAfterExit.status(), 200)
  assert.equal((await peerAfterExit.json()).user?.demo, true)
  assert.equal((await demoPeerPage.request.get(origin + '/api/invoices')).status(), 200)
  const peerExitResponse = demoPeerPage.waitForResponse((response) => response.url().endsWith('/api/demo/exit') && response.request().method() === 'POST')
  const peerExitNavigation = demoPeerPage.waitForURL(origin + '/', { waitUntil: 'domcontentloaded' })
  await demoPeerPage.getByRole('status').getByRole('button', { name: 'Exit Demo' }).click()
  const peerExit = await peerExitResponse
  const peerExitBody = await peerExit.json().catch(() => ({}))
  assert.equal(peerExit.status(), 200)
  assert.equal(peerExitBody.ok, true)
  await peerExitNavigation
  await demoPeerPage.waitForLoadState('domcontentloaded')
  await demoPeerPage.getByRole('heading', { name: /Stop chasing payments/ }).waitFor()
  await demoPeerContext.close()
  demoPeerContext = null
  await demoContext.close()
  demoContext = null

  await page.getByRole('link', { name: 'Get Started Free', exact: true }).first().click()
  signupEmail = randomUUID() + '@example.invalid'
  await page.getByLabel('Full name').fill('Browser Owner')
  await page.getByLabel('Business name').fill('Browser Business')
  await page.getByLabel('Email address').fill(signupEmail)
  await page.locator('input[name=password]').fill('DemoPass32095')
  await page.getByLabel('Confirm password').fill('DemoPass32095')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('heading', { name: 'Welcome, Browser' }).waitFor()
  await context.clearCookies()
  await page.goto(origin + '/login')
  await page.getByLabel('Email address').fill(signupEmail)
  await page.locator('input[name=password]').fill('DemoPass32095')
  await page.getByRole('button', { name: 'Log in' }).click()
  await page.getByRole('heading', { name: 'Welcome, Browser' }).waitFor()

  // An owner entering Demo Mode keeps the normal session underneath it; exit must restore it.
  await page.goto(origin)
  const ownerDemoEntryResponse = page.waitForResponse((response) => response.url().endsWith('/api/demo/enter') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Explore Demo' }).first().click()
  const ownerDemoEntry = await ownerDemoEntryResponse
  assert.equal(ownerDemoEntry.status(), 200)
  await page.getByRole('heading', { name: /Welcome, Demo/ }).waitFor()
  const ownerExitResponse = page.waitForResponse((response) => response.url().endsWith('/api/demo/exit') && response.request().method() === 'POST')
  const ownerExitNavigation = page.waitForURL(origin + '/app/overview', { waitUntil: 'domcontentloaded' })
  await page.getByRole('status').getByRole('button', { name: 'Exit Demo' }).click()
  const ownerExit = await ownerExitResponse
  const ownerExitBody = await ownerExit.json().catch(() => ({}))
  assert.equal(ownerExit.status(), 200)
  assert.equal(ownerExitBody.ok, true)
  await ownerExitNavigation
  await page.waitForLoadState('domcontentloaded')
  const ownerAfterExitResponse = await page.request.get(origin + '/api/auth/me')
  assert.equal(ownerAfterExitResponse.status(), 200)
  const ownerAfterExit = await ownerAfterExitResponse.json()
  assert.notEqual(ownerAfterExit.user?.demo, true)
  assert.equal(ownerAfterExit.user?.email, signupEmail)
  await page.getByRole('heading', { name: 'Welcome, Browser' }).waitFor()
  assert.equal(new URL(page.url()).pathname, '/app/overview')

  await page.getByRole('link', { name: 'Workforce', exact: true }).click()
  await page.getByRole('button', { name: 'Import Excel' }).click()
  const workerBook=XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workerBook,XLSX.utils.aoa_to_sheet([
    ['Full name','Monthly salary','Mobile number','Notification consent'],
    ...Array.from({length:6},(_,i)=>['Browser worker '+i,'123.45','+1202555010'+i,'Yes'])
  ]),'Workers')
  await page.locator('input[type=file]').setInputFiles({name:'workers.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(workerBook,{type:'buffer',bookType:'xlsx'})})
  await page.getByLabel('Full name row 1',{exact:true}).fill('Edited preview worker')
  await page.getByRole('button',{name:'Import all 6'}).click()
  await page.getByRole('row').filter({hasText:'Edited preview worker'}).waitFor()
  assert.equal(await page.getByRole('button',{name:'Deactivate',exact:true}).count(),6)
  await page.getByRole('button',{name:'Add worker',exact:true}).click()
  await page.getByLabel('Full name',{exact:true}).fill('Manual browser worker')
  await page.getByRole('button',{name:'Save worker'}).click()
  const manualRow=page.getByRole('row').filter({hasText:'Manual browser worker'})
  await manualRow.getByRole('button',{name:'Edit',exact:true}).click()
  await page.getByLabel('Department',{exact:true}).fill('Operations')
  await page.getByRole('button',{name:'Save worker'}).click()
  await manualRow.getByText('Operations').waitFor()
  await manualRow.getByRole('button',{name:'Deactivate'}).click()
  await manualRow.getByRole('button',{name:'Reactivate'}).waitFor()
  await auditPage(page, 'populated workers', errors)
  await page.getByRole('navigation', { name: 'Workforce sections' }).getByRole('link', { name: 'Tasks' }).click()
  const assign = page.getByRole('button', { name: 'Assign task' })
  await assign.focus()
  await page.keyboard.press('Enter')
  const assignment = page.getByRole('dialog', { name: 'Assign task' })
  await assignment.getByLabel('Task title').fill('Reconcile synthetic fixtures')
  await assignment.locator('select[name=ids]').selectOption({ index: 0 })
  await assignment.getByLabel('Deadline in workspace time').fill(new Date(Date.now() + 172800000).toISOString().slice(0, 16))
  await assignment.getByRole('button', { name: 'Assign task' }).click()
  await assignment.getByText(/Assigned TASK-/).waitFor()
  await page.keyboard.press('Escape')
  await assignment.waitFor({ state: 'hidden' })
  await page.locator('summary').filter({ hasText: 'Reconcile synthetic fixtures' }).waitFor()
  await page.getByRole('link', { name: 'Notifications', exact: true }).click()
  assert.equal(await page.getByRole('heading', { name: 'Connect WhatsApp' }).count(), 0)
  await page.getByText(/Shared WhatsApp Connection/).first().waitFor()
  await page.getByRole('link', { name: /WhatsApp Connection/i }).waitFor()
  await page.getByRole('button', { name: 'Send Notification', exact: true }).click()
  await page.getByLabel('Attachment').waitFor()
  await page.getByText(/WhatsApp is disconnected/i).waitFor()
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click().catch(() => page.keyboard.press('Escape'))
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), JSON.stringify(await page.locator('body *').evaluateAll(nodes => nodes.filter(n => n.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map(n => [n.tagName, n.className, Math.ceil(n.getBoundingClientRect().right)]))))
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('link', { name: 'Payroll', exact: true }).click()
  await page.getByRole('button', { name: 'Generate this month' }).click()
  await page.getByRole('button', { name: 'Record payment' }).first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Record payment' }).count(), 6)
  const visit=async name=>page.getByRole('link',{name,exact:true}).click()
  await visit('AI Copilot')
  await page.getByRole('button', { name: 'Show pending salaries', exact: true }).click()
  await page.getByText(/Pending salaries this month: INR 740.70/).waitFor()
  await page.getByRole('button', { name: 'New Chat' }).click()
  await page.getByLabel('Message AI Copilot').fill("Show this month's pending salaries")
  await page.getByRole('button', { name: 'Send instruction', exact: true }).click()
  await page.getByText(/Pending salaries this month: INR 740.70/).waitFor()
  for(const [parent,tab,title] of [['Receivables','Recovery','Recovery'],['Workforce','Tasks','Tasks'],['Workforce','Attendance','Attendance'],['Business Insights','Cash Flow','Cash Flow'],['Business Insights','Reports','Reports'],['Business Insights','Impact','Impact'],['Business Insights','Activity','Activity']]) {
    await visit(parent)
    await page.locator('.dp-tabs').getByRole('link',{name:tab,exact:true}).click()
    await page.getByRole('heading',{name:title,exact:true}).first().waitFor()
  }
  await visit('Overview')
  for(const label of ['Outstanding payments','Pending payroll','Active workers','Open tasks'])await page.locator('.dp-kpis').getByText(label).waitFor()
  await visit('Receivables')
  await page.getByRole('button', { name: 'Add Invoice', exact: true }).click()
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
  assert.equal(await page.getByRole('group', { name: 'Filter by channel' }).count(), 0)
  await page.getByLabel('Buyer WhatsApp number').fill('+919876543210')
  await page.getByLabel('WhatsApp recovery consent').check()
  await page.getByLabel('Preferred communication channel').selectOption('both')
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await page.getByText('Buyer communication preferences saved.').waitFor()
  await page.getByText('WhatsApp +919876543210').waitFor()
  await page.getByRole('button', { name: 'Record payment', exact: true }).click()
  await page.getByLabel('Amount received').fill('540.95')
  await page.getByLabel('I verified receipt').check()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Record payment', exact: true })
    .click()
  await page.getByText('Partially paid', { exact: true }).waitFor()
  await auditPage(page, 'partially paid invoice', errors)
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export evidence' }).click()
  assert.match((await download).suggestedFilename(), /\.pdf$/)
  await page.getByRole('link', { name: 'Inbox', exact: true }).click()
  await page.getByRole('group', { name: 'Filter inbox channel' }).getByRole('button', { name: 'WhatsApp', exact: true }).waitFor()
  assert.equal(await page.getByRole('group', { name: 'Filter by channel' }).count(), 0)
  await page.getByRole('navigation', { name: 'Workspace navigation' }).getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('heading',{name:'General settings'}).waitFor()
  for(const [category,heading] of [['Integrations','WhatsApp'],['Automation',/Workforce automation/i],['Attendance',/Mobile Attendance/i],['Owner Access',/Owner WhatsApp commands/i],['Reports',/Daily business reports/i]]){
    await page.locator('.dp-tabs').getByRole('link',{name:category,exact:true}).click()
    await page.getByRole('heading',{name:heading}).waitFor()
  }
  await page.locator('.dp-tabs').getByRole('link',{name:'Attendance',exact:true}).click()
  await page.getByRole('button',{name:'Sync Attendance'}).click()
  await page.getByText(/Mobile attendance/i).first().waitFor()
  if (capture) await page.screenshot({ path: 'test-results/settings.png' })
  await page.goto(origin + '/app/reports')
  await page.getByRole('heading',{name:'Daily Business Report',exact:true}).waitFor()
  await page.reload()
  await page.getByRole('heading', { name: /Daily Business Report/i }).waitFor()
  await page.goBack()
  await visit('General')
  await page.getByLabel('Email language').selectOption('Hindi')
  await page.getByRole('button', { name: 'Save settings' }).click()
  await page.getByText('Workspace preferences saved.').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(origin + '/app/overview')
  await page.getByRole('heading', { name: /Welcome,/ }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (capture) await page.screenshot({ path: 'test-results/mobile-overview.png' })
  await page.goto(origin)
  if (capture) await page.screenshot({ path: 'test-results/mobile-landing.png' })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goto(origin + '/app/overview')
  // Test T: complete universal multi-file upload workflow (CSV + XLSX + PDF) -> review -> edit -> import -> verify dashboard & MySQL
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Add Invoice', exact: true }).click()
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
  if (capture) await page.screenshot({ path: 'test-results/upload-preview.png' })
  await page
    .getByLabel('I verified the opening payment information for all selected invoices.')
    .check()
  await page.getByRole('button', { name: 'Import 3 invoices' }).click()
  await page.getByText('Imported 3 invoices.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Done' }).click()
  await visit('Receivables')
  await page.getByText('E2E-XLSX-1').waitFor()
  await page.getByText('E2E-CSV-1').waitFor()
  await page.getByText('E2E-PDF-1').waitFor()
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  await page.getByText('₹13,000').first().waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

  // Verify delete chat, clear all chats, and delete uploaded invoices workflows in browser
  await page.setViewportSize({ width: 1440, height: 1000 })
  await visit('Receivables')
  await page.getByRole('link', { name: 'E2E-PDF-1', exact: true }).click()
  await page.getByRole('tab', { name: /Payments/ }).click()
  await page.getByText('Online payment collection').waitFor()
  await page.getByText('Payment gateway not connected for this workspace.').first().waitFor()
  await page.getByRole('tab', { name: /Recovery/ }).click()
  await page.getByText('Recovery audit & AI activity').waitFor()
  await page.getByRole('tab', { name: /Documents/ }).click()
  await page.getByText('Documents & evidence').waitFor()
  await page.getByRole('tab', { name: /Conversation/ }).click()
  const selectedId = Number(new URL(page.url()).pathname.split('/').at(-1))
  await query(
    "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,normalized_body,quoted_body,message_id,processing_source,delivery_mode) SELECT business_id,id,'Incoming','Gmail',email,'Browser fixture','Fixture reply text\n\nOn Mon wrote:\n> Quoted line here','Fixture reply text','On Mon wrote:\n> Quoted line here',?, 'AI', NULL FROM live_invoice_balances WHERE id=? AND number='E2E-PDF-1'",
    [randomUUID(), selectedId],
  )
  await page.reload()
  await page.getByText('Fixture reply text').waitFor()
  assert.equal(await page.getByText('> Quoted line here').count(), 0)
  await page.getByRole('button', { name: 'Show quoted history' }).click()
  await page.getByText('> Quoted line here').waitFor()
  if (capture) await page.screenshot({ path: 'test-results/detail-conversation.png' })

  await page.getByLabel('Invoice recovery mode').selectOption('manual')
  await page.getByText('Manual override').waitFor()

  await page.getByRole('link', { name: 'Inbox', exact: true }).click()
  await page.getByLabel('Conversation actions').click()
  await page.getByRole('button', { name: 'Delete chat' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click()
  await page.getByText('Your invoice conversations appear here.').waitFor()

  // Delete one invoice row, then delete all remaining invoices
  await visit('Receivables')
  await page.getByRole('button', { name: 'Delete E2E-CSV-1' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete invoice' }).click()
  await page.getByText('Deleted invoice E2E-CSV-1.').waitFor()
  await page.getByRole('button', { name: 'Delete all' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete all' }).click()
  await page.getByText('Your workspace is empty. Add your first invoice to get started.').waitFor()
  await page.getByRole('link', { name: 'Overview', exact: true }).click()
  await page.getByText('₹0').first().waitFor()
  await page.getByText(/Verified live collections/).waitFor()
  await visit('Settings')
  await visit('Automation')
  await page.getByText('Recovery Autopilot mode').waitFor()
  await visit('Integrations')
  await page.getByRole('heading', { name: 'Gemini AI', exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Razorpay Payments', exact: true }).waitFor()
  await page.getByText('Payment gateway not connected', { exact: true }).first().waitFor()
  if (capture) await page.screenshot({ path: 'test-results/settings-ai-autopilot.png' })
  await page.goto(
    origin +
      '/payment/status?razorpay_payment_id=pay_invalid&razorpay_payment_link_id=plink_invalid&razorpay_payment_link_status=paid&razorpay_signature=bad',
  )
  await page.getByRole('heading', { name: 'Payment verification incomplete' }).waitFor()
  await page.getByText(/Automatic Razorpay API verification is active/).waitFor()
  assert.equal(await page.getByText('Please sign in.').count(), 0)

  // Public receipt flow without login: pending -> automatic API poll -> verified Test Mode receipt!
  const prevRzpEnv = {
    RAZORPAY_ENABLED: env.RAZORPAY_ENABLED,
    RAZORPAY_MODE: env.RAZORPAY_MODE,
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_ENABLED: env.RAZORPAY_WEBHOOK_ENABLED,
    RAZORPAY_POLLING_ENABLED: env.RAZORPAY_POLLING_ENABLED,
    RAZORPAY_WORKSPACE_ID: env.RAZORPAY_WORKSPACE_ID,
  }
  const publicUserEmail = randomUUID() + '@example.invalid'
  let publicPayState = 'authorized'
  try {
    const uRes = await query(
      "INSERT INTO users(name,email,password_hash) VALUES('Receipt QA',?,'$2a$10$12345678901234567890123456789012345678901234567890123')",
      [publicUserEmail],
    )
    const bRes = await query("INSERT INTO businesses(user_id,name,demo) VALUES(?,'Receipt Biz QA',0)", [
      uRes.insertId,
    ])
    const pubB = bRes.insertId
    await query('INSERT INTO business_settings(business_id) VALUES(?)', [pubB])
    await query('INSERT INTO payment_settings(business_id) VALUES(?)', [pubB])
    const buyRes = await query(
      "INSERT INTO buyers(business_id,name,email) VALUES(?,'Cedar Homeware (Demo)','buyer@example.invalid')",
      [pubB],
    )
    const invRes = await query(
      "INSERT INTO invoices(business_id,buyer_id,number,issued,due,total,opening_paid,notes,is_test) VALUES(?,?,'DP-BROWSER-2003','2026-11-01','2026-11-30','65000.00','0.00','Browser QA receipt test',1)",
      [pubB, buyRes.insertId],
    )
    const pubInv = invRes.insertId

    env.RAZORPAY_ENABLED = 'true'
    env.RAZORPAY_MODE = 'test'
    env.RAZORPAY_KEY_ID = 'rzp_test_browserkey1234'
    env.RAZORPAY_KEY_SECRET = 'browser_secret_key_xyz'
    env.RAZORPAY_WEBHOOK_ENABLED = 'false'
    env.RAZORPAY_POLLING_ENABLED = 'true'
    env.RAZORPAY_WORKSPACE_ID = String(pubB)

    const plinkId = 'plink_browser_pub_1'
    const refId = `DP_${pubB}_${pubInv}_brw`
    const payId = 'pay_browser_pub_1'
    await query(
      "INSERT INTO payment_links(business_id,invoice_id,provider,provider_account_id,provider_mode,is_test,provider_payment_link_id,reference_id,short_url,amount,amount_paise,amount_paid_paise,currency,accept_partial,is_tranche,status) VALUES(?,?,'razorpay',?,'test',1,?,?,'https://rzp.io/rzp/browsertest','50000.00',5000000,0,'INR',1,1,'created')",
      [pubB, pubInv, env.RAZORPAY_KEY_ID, plinkId, refId],
    )

    setRazorpayClientFactory(() => ({
      paymentLink: {
        async fetch() {
          return {
            id: plinkId,
            reference_id: refId,
            short_url: 'https://rzp.io/rzp/browsertest',
            amount: 5000000,
            amount_paid: publicPayState === 'captured' ? 5000000 : 0,
            currency: 'INR',
            status: publicPayState === 'captured' ? 'paid' : 'created',
            payments:
              publicPayState === 'captured'
                ? [{ payment_id: payId, status: 'captured', amount: 5000000, method: 'upi' }]
                : [],
          }
        },
      },
      payments: {
        async fetch() {
          return {
            id: payId,
            status: publicPayState,
            amount: 5000000,
            currency: 'INR',
            method: 'upi',
            order_id: 'order_browser_1',
            created_at: Math.floor(Date.now() / 1000),
          }
        },
      },
    }))

    const sig = createHmac('sha256', env.RAZORPAY_KEY_SECRET)
      .update(`${plinkId}|${refId}|paid|${payId}`)
      .digest('hex')

    const pubPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    observeRequests(pubPage, errors)
    pubPage.on('pageerror', (e) => errors.push(e.message))
    pubPage.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await pubPage.goto(
      `${origin}/payment/status?razorpay_payment_id=${payId}&razorpay_payment_link_id=${plinkId}&razorpay_payment_link_reference_id=${refId}&razorpay_payment_link_status=paid&razorpay_signature=${sig}`,
    )
    await pubPage.getByRole('heading', { name: 'Verification pending' }).waitFor()
    await pubPage.locator('p').filter({ hasText: /Please do not pay again/ }).waitFor()

    // Flip remote payment to captured and let the UI auto-poll to verified without reloading
    publicPayState = 'captured'
    await pubPage.getByRole('heading', { name: 'Razorpay test payment verified' }).waitFor({ timeout: 10000 })
    await pubPage.getByText(/Razorpay Test Mode transaction — no real money was debited or collected/).waitFor()
    await pubPage.getByText(payId).waitFor()
    await pubPage.getByText('₹15,000').waitFor()
    await pubPage.close()
  } finally {
    setRazorpayClientFactory(null)
    Object.assign(env, prevRzpEnv)
    await query('DELETE FROM users WHERE email=?', [publicUserEmail]).catch(() => {})
  }

  assert.deepEqual(errors, [])
  console.log(
    'Browser PASS: six-worker Excel import, editing, manual worker, campaign, payroll, assistant, mobile Workforce, landing, signup, manual invoice, partial payment, evidence download, settings, mobile layout, Razorpay gateway UI, and universal multi-file upload.',
  )
} finally {
  await demoPeerContext?.close().catch(() => {})
  await demoContext?.close().catch(() => {})
  await browser?.close()
  await new Promise((ok) => server.close(ok))
  if (signupEmail) await query('DELETE FROM users WHERE email=?', [signupEmail])
  await pool.end()
}

