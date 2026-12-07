import { createHmac, timingSafeEqual } from 'node:crypto'
import { env, query, one, requireThat } from '../db.js'
import { mode, checkLive } from '../transport.js'
import { gmailTransport } from '../mail.js'
import { templates } from './domain.js'
function cloud(b) {
  return (
    String(b) === env.WORKFORCE_WA_BUSINESS_ID &&
    env.WORKFORCE_WA_TOKEN &&
    /^\d+$/.test(env.WORKFORCE_WA_PHONE_ID || '') &&
    /^v\d+\.\d+$/.test(env.WORKFORCE_WA_VERSION || '')
  )
}
export function capabilities(s) {
  return {
    email: mode(s) === 'Gmail',
    manual: true,
    cloud: !!cloud(s.business_id),
    mailbox: mode(s) === 'Gmail' ? s.mailbox : null,
  }
}
export async function submit(s, j) {
  if (j.channel === 'email') {
    checkLive(s)
    const sent = await gmailTransport().sendMail({
      from: env.EMAIL_USER,
      to: j.destination,
      subject: j.title,
      text: j.body,
      messageId: '<workforce-' + j.business_id + '-' + j.id + '@duespilot.local>',
    })
    requireThat(
      sent.accepted?.some((a) => String(a).toLowerCase() === j.destination.toLowerCase()),
      502,
      'Recipient rejected.',
    )
    return sent.messageId
  }
  requireThat(
    cloud(s.business_id),
    409,
    'WhatsApp Business API is not configured for this workspace.',
  )
  const source = templates[j.template]?.[j.language === 'Hindi' ? 1 : 0]
  requireThat(
    source && !j.custom_body,
    422,
    'WhatsApp Business requires an approved standard template.',
  )
  const name = (env.WORKFORCE_WA_TEMPLATE_PREFIX || 'duespilot_') + j.template
  const params = [...source.matchAll(/\{(name|department|company)\}/g)].map(([, k]) => ({
    type: 'text',
    text: k === 'company' ? s.company : j[k] || '—',
  }))
  const r = await fetch(
    'https://graph.facebook.com/' +
      env.WORKFORCE_WA_VERSION +
      '/' +
      env.WORKFORCE_WA_PHONE_ID +
      '/messages',
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.WORKFORCE_WA_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: j.destination.slice(1),
        type: 'template',
        template: {
          name,
          language: { code: j.language === 'Hindi' ? 'hi' : 'en' },
          components: [{ type: 'body', parameters: params }],
        },
      }),
      signal: AbortSignal.timeout(15000),
    },
  )
  if (!r.ok)
    throw Object.assign(Error('WhatsApp submission returned HTTP ' + r.status), {
      responseCode: r.status === 429 ? 450 : r.status < 500 ? 550 : undefined,
    })
  const data = await r.json()
  requireThat(data.messages?.[0]?.id, 502, 'No provider message ID.')
  return data.messages[0].id
}
export function callbacks(app) {
  const path = '/api/webhooks/workforce-whatsapp'
  app.get(path, (req, res) => {
    if (
      !env.WORKFORCE_WA_VERIFY_TOKEN ||
      req.query['hub.mode'] !== 'subscribe' ||
      req.query['hub.verify_token'] !== env.WORKFORCE_WA_VERIFY_TOKEN
    )
      return res.sendStatus(403)
    res.type('text/plain').send(String(req.query['hub.challenge'] || ''))
  })
  app.post(path, async (req, res) => {
    const raw = req.body
    if (!Buffer.isBuffer(raw) || !env.WORKFORCE_WA_APP_SECRET) return res.sendStatus(403)
    const expected = Buffer.from(
      'sha256=' + createHmac('sha256', env.WORKFORCE_WA_APP_SECRET).update(raw).digest('hex'),
    )
    const sig = Buffer.from(req.get('X-Hub-Signature-256') || '')
    if (expected.length !== sig.length || !timingSafeEqual(expected, sig))
      return res.sendStatus(403)
    for (const entry of JSON.parse(raw).entry || [])
      for (const change of entry.changes || []) {
        const v = change.value
        if (
          !cloud(env.WORKFORCE_WA_BUSINESS_ID) ||
          v.metadata?.phone_number_id !== env.WORKFORCE_WA_PHONE_ID
        )
          continue
        for (const x of v.statuses || []) {
          const state = {
            sent: 'Sent',
            delivered: 'Delivered',
            read: 'Delivered',
            failed: 'Failed',
          }[x.status]
          if (state) {
            const result = await query(
              "UPDATE workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id SET r.state=? WHERE n.channel='cloud' AND r.business_id=? AND r.provider_id=? AND r.state IN ('Submitted','Sent')",
              [state, env.WORKFORCE_WA_BUSINESS_ID, x.id],
            )
            if (
              !result.affectedRows &&
              (await one(
                "SELECT r.id FROM workforce_notification_recipients r JOIN workforce_notifications n ON n.id=r.notification_id WHERE r.business_id=? AND n.channel='cloud' AND r.state='Processing' LIMIT 1",
                [env.WORKFORCE_WA_BUSINESS_ID],
              ))
            )
              return res.sendStatus(503)
          }
        }
      }
    res.sendStatus(200)
  })
}
