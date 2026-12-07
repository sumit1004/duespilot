import test from 'node:test'
import assert from 'node:assert/strict'
import { env } from '../backend/db.js'
import {
  normalizeModelId,
  validateModelFormat,
  classifyAiError,
  sanitizeAiText,
} from '../backend/ai.js'
import {
  normalizeEmailContent,
  detectAutomatedEmail,
  isClosingAcknowledgementOnly,
} from '../backend/normalize.js'
import { renderEmailTemplate } from '../backend/templates.js'

test('AI model ID normalization and strict API identifier validation', () => {
  assert.equal(normalizeModelId('Gemini 3.5 Flash Lite'), 'gemini-3.5-flash-lite')
  assert.equal(normalizeModelId('models/gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite')
  assert.equal(normalizeModelId('Gemini 3.8 Flash'), 'gemini-3.8-flash')
  assert.equal(validateModelFormat('gemini-3.5-flash-lite'), true)
  assert.equal(validateModelFormat('Gemini Invalid Model Name'), false)
  assert.equal(validateModelFormat(''), false)
})

test('classifyAiError distinguishes HTTP 400, 401/403, 404, 429, 503/504, network errors, and scrubs secrets', () => {
  const prevKey = env.GEMINI_API_KEY
  try {
    env.GEMINI_API_KEY = 'AIzaSySecretKeyShouldNeverLeak12345'

    const err400 = classifyAiError({
      status: 400,
      message: JSON.stringify({
        error: { code: 400, message: 'unexpected model name format', status: 'INVALID_ARGUMENT' },
      }),
    })
    assert.equal(err400.httpStatus, 400)
    assert.equal(err400.permanent, true)
    assert.equal(err400.retryable, false)
    assert.equal(err400.kind, 'configuration')

    const err403 = classifyAiError({ status: 403, message: 'API key invalid AIzaSySecretKeyShouldNeverLeak12345' })
    assert.equal(err403.httpStatus, 403)
    assert.equal(err403.permanent, true)
    assert.equal(err403.message.includes('AIzaSySecret'), false)

    const err404 = classifyAiError({ status: 404, message: 'models/gemini-old is not found' })
    assert.equal(err404.httpStatus, 404)
    assert.equal(err404.kind, 'model_unavailable')

    const err429 = classifyAiError({
      status: 429,
      headers: { 'retry-after': '25' },
      message: JSON.stringify({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }),
    })
    assert.equal(err429.httpStatus, 429)
    assert.equal(err429.retryable, true)
    assert.equal(err429.retryAfterSeconds, 25)

    const err503 = classifyAiError({
      status: 503,
      message: JSON.stringify({ error: { code: 503, message: 'high demand', status: 'UNAVAILABLE' } }),
    })
    assert.equal(err503.httpStatus, 503)
    assert.equal(err503.permanent, false)
    assert.equal(err503.retryable, true)

    const errNet = classifyAiError(Object.assign(new Error('fetch failed'), { code: 'ETIMEDOUT' }))
    assert.equal(errNet.httpStatus, 503)
    assert.equal(errNet.kind, 'network')
    assert.equal(sanitizeAiText('Key AIzaSySecretKeyShouldNeverLeak12345 failed').includes('SecretKey'), false)
  } finally {
    env.GEMINI_API_KEY = prevKey
  }
})

test('normalizeEmailContent separates clean latest message from Gmail quotes and detects auto-replies', () => {
  const raw = [
    'Please resend the invoice PDF.',
    '',
    'Thanks,',
    'Buyer Team',
    '',
    'On Mon, Dec 7, 2026 at 4:17 PM <billing@example.com> wrote:',
    '> Dear Buyer,',
    '> Please pay INR 65,000.',
  ].join('\n')

  const norm = normalizeEmailContent({ body: raw })
  assert.equal(norm.cleanText.includes('Please resend the invoice PDF.'), true)
  assert.equal(norm.cleanText.includes('Dear Buyer,'), false)
  assert.equal(norm.hasQuoted, true)
  assert.equal(norm.quotedText.includes('Dear Buyer,'), true)

  assert.equal(
    detectAutomatedEmail({ subject: 'Re: Invoice', body: 'Hello', headers: { 'Auto-Submitted': 'auto-replied' } }).automated,
    true,
  )
  assert.equal(
    detectAutomatedEmail({ subject: 'Automatic reply: Out of Office', body: 'I am on vacation until Monday' }).automated,
    true,
  )
  assert.equal(
    detectAutomatedEmail({ subject: 'Delivery Status Notification (Failure)', body: 'Address not found', address: 'mailer-daemon@googlemail.com' }).automated,
    true,
  )
  assert.equal(
    detectAutomatedEmail({ subject: 'Re: DP-2003', body: 'Please share the link', address: 'buyer@example.com' }).automated,
    false,
  )
  assert.equal(isClosingAcknowledgementOnly('Thank you, receipt received!'), true)
  assert.equal(isClosingAcknowledgementOnly('We will pay on Friday'), false)
})

test('renderEmailTemplate renders English and Hindi dynamic templates with live data', () => {
  const partial = renderEmailTemplate('partial_payment_ack', {
    language: 'English',
    buyerName: 'Cedar Homeware (Demo)',
    businessName: 'tarq digital',
    invoiceNumber: 'DP-LIVE-2003',
    paidAmount: '50000.00',
    remainingBalance: '15000.00',
    outstanding: '15000.00',
    isTest: true,
    method: 'Razorpay (UPI)',
  })
  assert.equal(partial.kind, 'Acknowledgement')
  assert.match(partial.body, /50,000/)
  assert.match(partial.body, /15,000/)
  assert.match(partial.body, /Test Mode/i)

  const hiReminder = renderEmailTemplate('overdue_reminder', {
    language: 'Hindi',
    buyerName: 'Cedar Homeware',
    businessName: 'tarq digital',
    invoiceNumber: 'DP-101',
    dueDate: '2026-12-01',
    overdueDays: 6,
    outstanding: '15000.00',
    paymentLink: { short_url: 'https://rzp.io/rzp/hi123', amount: '15000.00', is_test: true },
  })
  assert.equal(hiReminder.kind, 'Reminder')
  assert.match(hiReminder.body, /https:\/\/rzp\.io\/rzp\/hi123/)
  assert.match(hiReminder.body, /Test Mode/i)

  const bal = renderEmailTemplate('balance_enquiry', {
    language: 'English',
    buyerName: 'Cedar Homeware',
    businessName: 'tarq digital',
    invoiceNumber: 'DP-LIVE-2003',
    dueDate: '2026-12-10',
    outstanding: '15000.00',
    paymentLink: { short_url: 'https://rzp.io/rzp/bal123', amount: '15000.00', is_test: true },
  })
  assert.equal(bal.kind, 'Clarification')
  assert.match(bal.body, /15,000/)
  assert.match(bal.body, /https:\/\/rzp\.io\/rzp\/bal123/)
})
