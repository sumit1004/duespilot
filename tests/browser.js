import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { env, query, pool } from '../backend/db.js'
import { createApp } from '../backend/server.js'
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
let browser, owner, signupEmail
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
  await page.getByRole('button', { name: 'Explore Demo' }).click()
  await page.getByRole('heading', { name: /Welcome, / }).waitFor()
  owner = (await (await page.request.get(origin + '/api/auth/me')).json()).user.id
  await page.screenshot({ path: 'test-results/overview.png' })
  await page.getByRole('link', { name: 'Invoices', exact: true }).click()
  await page.getByRole('button', { name: 'Add invoice' }).click()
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
  await page
    .getByRole('combobox', { name: 'Conversations', exact: true })
    .selectOption('Needs approval')
  await page.getByRole('button', { name: 'Edit draft' }).click()
  await page
    .getByRole('textbox', { name: 'Subject', exact: true })
    .fill('Edited fictional reminder')
  await page.getByRole('button', { name: 'Save draft' }).click()
  await page.getByRole('heading', { name: 'Edited fictional reminder' }).waitFor()
  await page.getByRole('button', { name: 'Approve simulation' }).click()
  await page.getByText('Simulated email recorded.', { exact: true }).waitFor()
  await page.getByRole('button', { name: /Aarav Shah/ }).click()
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
  await page.getByRole('link', { name: 'Get Started Free', exact: true }).first().click()
  signupEmail = randomUUID() + '@example.invalid'
  await page.getByLabel('Full name').fill('Browser Owner')
  await page.getByLabel('Business name').fill('Browser Business')
  await page.getByLabel('Email address').fill(signupEmail)
  await page.locator('input[name=password]').fill('DemoPass32095')
  await page.getByLabel('Confirm password').fill('DemoPass32095')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.getByRole('heading', { name: 'Welcome, Browser' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Browser PASS: landing, isolated demo, manual invoice, partial payment, evidence download, draft editing and approval, settings, mobile layout and signup. Zero console errors.',
  )
} finally {
  await browser?.close()
  await new Promise((ok) => server.close(ok))
  if (owner) await query('DELETE FROM users WHERE id=? AND email LIKE ?', [owner, '%@demo.invalid'])
  if (signupEmail) await query('DELETE FROM users WHERE email=?', [signupEmail])
  await pool.end()
}
