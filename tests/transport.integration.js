// Protocol fixtures exercise the live path without external network or mailbox access.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { env, tx, query, one, pool } from '../backend/db.js'
import { workspace, sampleRow } from './fixtures.js'
import { createInvoice, details } from '../backend/ledger.js'
import { executeTool } from '../backend/agent.js'
import { approve, syncInbox } from '../backend/mail.js'
import { emailConnectionState } from '../backend/transport.js'
import { today, shiftDate } from '../backend/domain.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')
const address = 'buyer@example.invalid',
  mailbox = randomUUID() + '@example.invalid'
Object.assign(env, {
  LIVE_EMAIL_ENABLED: 'true',
  EMAIL_USER: mailbox,
  EMAIL_APP_PASSWORD: 'fixture-only',
  ALLOWED_BUYER_EMAILS: address,
  GEMINI_API_KEY: '',
})
test('mail protocol fixtures and approval boundaries', async (t) => {
  let owner,
    id,
    draft,
    messageId,
    sends = 0
  try {
    await tx(async (db) => {
      owner = await workspace(db, {
        name: 'Mail QA',
        business: 'Transport fixture',
        email: randomUUID() + '@example.invalid',
        hash: 'disabled',
      })
      await query('UPDATE businesses SET mailbox=? WHERE id=?', [mailbox, owner.b], db)
      id = await createInvoice(db, owner.b, {
        ...sampleRow(0),
        number: 'MAIL-1042',
        email: address,
      })
    })
    const create = () =>
      tx((db) =>
        executeTool(
          db,
          owner.b,
          id,
          null,
          'create_email_draft',
          {
            subject: 'Invoice MAIL-1042',
            body: 'Please review the attached balance.',
            reason: 'Overdue invoice.',
            kind: 'Reminder',
          },
          'Manual',
        ),
      )
    await t.test(
      'recipient allowlist and approval version enforced before submission',
      async () => {
        draft = (await create()).draft
        const savedAllowlist = env.ALLOWED_BUYER_EMAILS
        try {
          env.ALLOWED_BUYER_EMAILS = 'different@example.invalid'
          await assert.rejects(
            approve(owner.b, draft, 1, () => {
              throw Error('unexpected submission')
            }),
            /recipient list/,
          )
          env.ALLOWED_BUYER_EMAILS = address
          await assert.rejects(approve(owner.b, draft, 9), /changed/)
          assert.equal((await details(owner.b, id)).emails.length, 0)
        } finally {
          env.ALLOWED_BUYER_EMAILS = savedAllowlist
        }
      },
    )
    await t.test('mailbox diagnostics separate missing binding, mismatch, and connected states', () => {
      assert.equal(emailConnectionState({ demo: false, mailbox: '' }).status, 'mailbox_unbound')
      assert.equal(emailConnectionState({ demo: false, mailbox: 'other@example.invalid' }).status, 'mailbox_mismatch')
      assert.equal(emailConnectionState({ demo: false, mailbox }).status, 'connected')
    })
    await t.test('draft approval identifies recipient and Gmail connectivity changes separately', async () => {
      const savedLive = env.LIVE_EMAIL_ENABLED
      try {
        await query(
          `UPDATE buyers AS b
           JOIN invoices AS i
             ON i.buyer_id = b.id
            AND i.business_id = b.business_id
           SET b.email=?
           WHERE i.business_id=? AND i.id=?`,
          ['changed@example.invalid', owner.b, id],
        )
        await assert.rejects(
          approve(owner.b, draft, 1, () => {
            throw Error('unexpected submission')
          }),
          /Buyer recipient changed/i,
        )
        await query(
          `UPDATE buyers AS b
           JOIN invoices AS i
             ON i.buyer_id = b.id
            AND i.business_id = b.business_id
           SET b.email=?
           WHERE i.business_id=? AND i.id=?`,
          [address, owner.b, id],
        )
        env.LIVE_EMAIL_ENABLED = 'false'
        await assert.rejects(
          approve(owner.b, draft, 1, () => { throw Error('unexpected submission') }),
          /Gmail is disconnected/i,
        )
      } finally {
        await query(
          `UPDATE buyers AS b
           JOIN invoices AS i
             ON i.buyer_id = b.id
            AND i.business_id = b.business_id
           SET b.email=?
           WHERE i.business_id=? AND i.id=?`,
          [address, owner.b, id],
        ).catch(() => {})
        env.LIVE_EMAIL_ENABLED = savedLive
      }
    })
    await t.test(
      'one approved submission, recorded only after transport accepts the recipient',
      async () => {
        const transport = () => ({
          sendMail: async (m) => {
            sends++
            assert.equal(m.to, address)
            assert.equal(m.from, mailbox)
            messageId = m.messageId
            return { accepted: [address], response: '250 fixture accepted' }
          },
        })
        assert.deepEqual(await approve(owner.b, draft, 1, transport), { state: 'Accepted' })
        await assert.rejects(approve(owner.b, draft, 1, transport))
        assert.equal(sends, 1)
        const i = await details(owner.b, id)
        assert.equal(i.emails[0].message_id, messageId)
        assert.equal(i.sent, 1)
      },
    )
    await t.test(
      'IMAP tracks UID validity, imports relevant reply, ignores unrelated mail, and deduplicates rescans',
      async () => {
        const messages = [
          { uid: 1, from: 'unrelated@example.invalid', subject: 'Private mail', body: 'unrelated' },
          { uid: 2, from: address, subject: 'Other topic', body: 'Unrelated personal message' },
          {
            uid: 3,
            from: address,
            subject: 'Re: invoice',
            body: 'Please verify our transfer.',
            refs: messageId,
          },
        ]
        let validity = 22,
          fetches = 0
        const client = () => ({
          mailbox: { uidValidity: validity, exists: messages.length },
          on() {},
          async connect() {},
          async logout() {},
          async getMailboxLock() {
            return { release() {} }
          },
          async search() {
            return messages.map((x) => x.uid)
          },
          async fetchOne(uid, opts) {
            const m = messages.find((x) => x.uid === uid)
            if (!opts.source) return { size: 350, envelope: { from: [{ address: m.from }] } }
            fetches++
            return {
              internalDate: new Date(),
              source: Buffer.from(
                [
                  'From: ' + m.from,
                  'To: ' + mailbox,
                  'Subject: ' + m.subject,
                  'Message-ID: <fixture-' + uid + '@example.invalid>',
                  ...(m.refs ? ['In-Reply-To: ' + m.refs] : []),
                  'Content-Type: text/plain; charset=utf-8',
                  '',
                  '' + m.body,
                ].join('\r\n'),
              ),
            }
          },
        })
        assert.equal((await syncInbox(owner.b, client)).imported, 1)
        const seen = fetches
        assert.equal((await syncInbox(owner.b, client)).imported, 0)
        assert.equal(fetches, seen)
        validity++
        assert.equal((await syncInbox(owner.b, client)).imported, 0)
        const i = await details(owner.b, id)
        assert.equal(i.emails.length, 2)
        assert.equal(i.emails[0].analysis, 'Review')
        assert.equal(i.outstanding, '68400.00')
        const state = await one('SELECT * FROM email_sync_state WHERE business_id=?', [owner.b])
        assert.equal(Number(state.last_uid), 3)
        assert.ok(state.last_success)
      },
    )
    await t.test('uncertain SMTP submission remains blocked against automatic retry', async () => {
      const id2 = await tx((db) => createInvoice(db, owner.b, { ...sampleRow(1), email: address }))
      const d = await tx((db) =>
        executeTool(
          db,
          owner.b,
          id2,
          null,
          'create_email_draft',
          {
            kind: 'Reminder',
            subject: 'Invoice ' + sampleRow(1).number,
            body: 'Please confirm payment timing.',
            reason: 'Overdue.',
          },
          'Manual',
        ),
      )
      const transport = () => ({
        sendMail: async () => {
          throw Error('Connection lost during submission')
        },
      })
      await assert.rejects(approve(owner.b, d.draft, 1, transport), /uncertain/)
      await assert.rejects(approve(owner.b, d.draft, 1, transport), /processed/)
      const i = await details(owner.b, id2)
      assert.equal(i.approvals[0].state, 'Uncertain')
      assert.equal(i.emails.length, 0)
    })
  } finally {
    if (owner) await query('DELETE FROM users WHERE id=?', [owner.user])
    await pool.end()
  }
})
