import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { env, query, pool } from '../backend/db.js'
import { createApp } from '../backend/server.js'
import { auditPage, observeRequests } from './accessibility.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
// Use a separate local HTTP server, real MySQL, and deterministic offline integration configuration.
env.GEMINI_API_KEY = ''
env.LIVE_EMAIL_ENABLED = 'false'
env.RAZORPAY_ENABLED = 'false'
env.RAZORPAY_WORKSPACE_ID = '2147483647'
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
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const errors = []
  observeRequests(page, errors)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const capture = process.env.CAPTURE_TEST_IMAGES === 'true'
  if (capture) await mkdir('test-results', { recursive: true })
  for (const path of ['/login', '/attendance', '/payment/status']) {
    await page.goto(origin + path)
    await page.waitForLoadState('networkidle')
    await page.getByRole('heading', { level: 1 }).first().waitFor()
    await auditPage(page, path, errors)
  }
  await page.goto(origin)
  await page.getByRole('heading', { name: /Stop chasing payments/ }).waitFor()
  if (capture) await page.screenshot({ path: 'test-results/landing.png' })
  await auditPage(page, 'landing', errors)
  await page.getByRole('link', { name: 'Get Started Free', exact: true }).first().click()
  signupEmail = randomUUID() + '@example.invalid'
  await page.getByLabel('Full name').fill('Browser Owner')
  await auditPage(page, 'signup', errors)
  await page.getByLabel('Business name').fill('Browser Business')
  await page.getByLabel('Email address').fill(signupEmail)
  await page.locator('input[name=password]').fill('DemoPass32095')
  await page.getByLabel('Confirm password').fill('DemoPass32095')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await page.waitForURL('**/app/overview')
  const phase=process.argv[2]||'after'
  const dest='test-results/redesign/'+phase
  if (capture) await mkdir(dest,{recursive:true})
  const paths=['overview','invoices','inbox','recovery','workforce/workers','workforce/tasks','workforce/attendance','workforce/payroll','workforce/notifications','copilot','cash-flow','reports','activity','settings']
  if(phase==='after')paths.push('impact',...['integrations','automation','attendance','owner','reports','account'].map(t=>'settings/'+t))
  for(const route of paths){
    await page.goto(origin+'/app/'+route)
    await page.waitForLoadState('networkidle')
    if (capture) await page.screenshot({path:dest+'/'+route.replace('/','-')+'.png'})
    await auditPage(page, route, errors)
    if(phase==='after'){
      assert.equal(await page.locator('.dp-nav a[aria-current=page]').count(),1,route)
      assert.equal(await page.locator('.dp-nav a').count(),6)
      for(const width of [1440,1280,1024,768,390]){
        await page.setViewportSize({width,height:900})
        const extra=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
        if(extra>1)errors.push(route+' overflow '+width+': '+extra)
        if(capture && width===390)await page.screenshot({path:dest+'/'+route.replace('/','-')+'-mobile.png'})
        if(width===390 && route==='overview') {
          const menu = page.getByRole('button', { name: 'Open navigation' })
          await menu.focus()
          await page.keyboard.press('Enter')
          const dialog = page.getByRole('dialog', { name: 'Workspace menu' })
          await dialog.waitFor()
          await page.keyboard.press('Tab')
          assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)))
          await auditPage(page, 'mobile navigation', errors)
          await page.keyboard.press('Escape')
          await dialog.waitFor({ state: 'hidden' })
          assert.ok(await menu.evaluate(el => el === document.activeElement))
        }
      }
      await page.setViewportSize({width:1440,height:1000})
    }
    console.log(route,await page.locator('h1').allTextContents())
  }
  if(phase==='after'){
    await page.getByRole('link',{name:'Workforce',exact:true}).click()
    await page.getByRole('link',{name:'Tasks',exact:true}).click()
    await page.reload()
    await page.getByRole('link',{name:'Tasks',exact:true}).waitFor()
    await page.goBack()
    assert.match(page.url(),/workforce(\/workers)?$/)
    await page.goForward()
    assert.match(page.url(),/workforce\/tasks/)
  }
  assert.deepEqual(errors,[])
} finally {
  await browser?.close()
  await new Promise((ok) => server.close(ok))
  if (signupEmail) await query('DELETE FROM users WHERE email=?', [signupEmail])
  await pool.end()
}
