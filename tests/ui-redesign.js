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
  await page.waitForURL('**/app/overview')
  const phase=process.argv[2]||'after'
  const dest='test-results/redesign/'+phase
  await mkdir(dest,{recursive:true})
  const paths=['overview','invoices','inbox','recovery','workforce/workers','workforce/tasks','workforce/attendance','workforce/payroll','workforce/notifications','copilot','cash-flow','reports','activity','settings']
  if(phase==='after')paths.push('impact',...['integrations','automation','attendance','owner','reports','account'].map(t=>'settings/'+t))
  for(const route of paths){
    await page.goto(origin+'/app/'+route)
    await page.waitForLoadState('networkidle')
    await page.screenshot({path:dest+'/'+route.replace('/','-')+'.png'})
    if(phase==='after'){
      assert.equal(await page.locator('.dp-nav a[aria-current=page]').count(),1,route)
      assert.equal(await page.locator('.dp-nav a').count(),6)
      for(const width of [1440,1280,1024,768,390]){
        await page.setViewportSize({width,height:900})
        const extra=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
        if(extra>1)errors.push(route+' overflow '+width+': '+extra)
        if(width===390)await page.screenshot({path:dest+'/'+route.replace('/','-')+'-mobile.png'})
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
