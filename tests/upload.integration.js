// MySQL-backed API regression tests for universal multi-file invoice upload & confirmation.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import request from 'supertest'
import * as XLSX from 'xlsx'
import { createApp } from '../backend/server.js'
import { query, pool, env } from '../backend/db.js'
import { samplePDF, sampleRow } from './fixtures.js'
if (!/_(qa|test)$/.test(process.env.DB_NAME || ''))
  throw Error('Set DB_NAME to a dedicated schema ending in _qa or _test before running this suite.')

env.GEMINI_API_KEY = ''
env.LIVE_EMAIL_ENABLED = 'false'

const app = createApp()
const owners = []
const newClient = () => ({ http: request.agent(app), csrf: '' })

async function call(c, method, url, v) {
  let req = c.http[method]('/api' + url).set('X-CSRF-Token', c.csrf)
  if (v !== undefined) req = req.send(v)
  const r = await req
  if (r.body?.csrf) c.csrf = r.body.csrf
  return r
}

async function signup(c) {
  await call(c, 'get', '/auth/me')
  const data = {
    name: 'Upload Tester',
    business: 'Upload QA ' + randomUUID().slice(0, 6),
    email: randomUUID() + '@example.invalid',
    password: 'Correct028465',
    confirm: 'Correct028465',
  }
  const result = await call(c, 'post', '/auth/signup', data)
  assert.equal(result.status, 201, result.text)
  owners.push(result.body.user.id)
  return result.body.user.business_id
}

function makeWorkbook(sheets, bookType = 'xlsx') {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name)
  }
  return XLSX.write(wb, { type: 'buffer', bookType })
}

test('Universal multi-file invoice upload API & security workflows', async (t) => {
  const a = newClient()
  const b = newClient()
  try {
    await signup(a)
    await signup(b)

    await t.test(
      'legacy /api/invoices/import handles human-readable headers & missing numbers cleanly',
      async () => {
        const csv =
          'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
          'LEG-1,Legacy Co,legacy@example.invalid,2026-01-01,2026-01-10,1500,0\n' +
          ',No Number 1,n1@example.invalid,2026-01-01,2026-01-10,500,0\n' +
          ',No Number 2,n2@example.invalid,2026-01-01,2026-01-10,600,0\n'
        const r = await a.http
          .post('/api/invoices/import')
          .set('X-CSRF-Token', a.csrf)
          .attach('file', Buffer.from(csv), 'legacy-headers.csv')
        assert.equal(r.status, 200, r.text)
        assert.equal(r.body.preview[0].error, '')
        assert.match(r.body.preview[1].error, /Invoice number is missing/)
        assert.match(r.body.preview[2].error, /Invoice number is missing/)
        assert.ok(!/Duplicate/.test(r.body.preview[2].error))
      },
    )

    await t.test(
      'Tests K, L, M, N, O, P, Q, R, S: mixed upload, corrupt resilience, cross-file duplicates, auth isolation, idempotent confirm',
      async () => {
        const pdf1 = await samplePDF({ ...sampleRow(0), number: 'PDF-101' })
        const pdf2 = await samplePDF({ ...sampleRow(1), number: 'PDF-102' })
        const csvBuf = Buffer.from(
          'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
            'CSV-201,CSV Buyer,csv@example.invalid,2026-01-02,2026-01-20,12345.67,2345.12\n' +
            'SHARED-999,Dup Buyer,dup@example.invalid,2026-01-02,2026-01-20,5000,0\n' +
            'FIX-301,Missing Email Co,,2026-01-03,,3000,0\n' +
            ',Empty Number Co,empty@example.invalid,2026-01-03,2026-01-12,1000,0\n',
        )
        const xlsxBuf = makeWorkbook(
          {
            Instructions: [['Do not import me', 'Read carefully']],
            Invoices: [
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
                'XLS-401',
                'XLSX Buyer',
                'xlsx@example.invalid',
                '2026-01-04',
                '2026-01-25',
                9000,
                1000,
              ],
              [
                'SHARED-999',
                'Dup Buyer',
                'dup@example.invalid',
                '2026-01-02',
                '2026-01-20',
                5000,
                0,
              ],
            ],
          },
          'xlsx',
        )
        const xlsBuf = makeWorkbook(
          {
            Invoices: [
              ['number', 'buyer', 'email', 'issued', 'due', 'total', 'opening_paid'],
              [
                'XLS-402',
                'Legacy Excel Buyer',
                'xls@example.invalid',
                '2026-01-05',
                '2026-01-25',
                4000,
                0,
              ],
            ],
          },
          'xls',
        )
        const corruptPdf = Buffer.from('%PDF-1.4 broken file without eof')

        const previewRes = await a.http
          .post('/api/invoices/upload/preview')
          .set('X-CSRF-Token', a.csrf)
          .attach('files', pdf1, 'one.pdf')
          .attach('files', pdf2, 'two.pdf')
          .attach('files', csvBuf, 'batch.csv')
          .attach('files', xlsxBuf, 'sheet.xlsx')
          .attach('files', xlsBuf, 'legacy.xls')
          .attach('files', corruptPdf, 'corrupt.pdf')

        assert.equal(previewRes.status, 200, previewRes.text)
        const batchId = previewRes.body.batch_id
        assert.ok(batchId)
        assert.equal(previewRes.body.files.length, 6)
        assert.equal(previewRes.body.summary.failed_files_count, 1)
        const corruptEntry = previewRes.body.files.find((f) => f.name === 'corrupt.pdf')
        assert.equal(corruptEntry.status, 'Failed')

        const recs = previewRes.body.records
        // Test K: each PDF has its own document_id and missing opening_paid requires review (Test S)
        const rPdf1 = recs.find((r) => r.number === 'PDF-101')
        const rPdf2 = recs.find((r) => r.number === 'PDF-102')
        assert.ok(rPdf1.document_id && rPdf2.document_id && rPdf1.document_id !== rPdf2.document_id)
        assert.equal(rPdf1.status, 'Needs review')
        assert.equal(rPdf1.opening_paid_confirmed, false)

        // Test G & L: CSV decimal calculation & XLSX/XLS records combined
        const rCsv = recs.find((r) => r.number === 'CSV-201')
        assert.equal(rCsv.status, 'Ready')
        assert.equal(rCsv.outstanding, '10000.55')
        assert.equal(recs.find((r) => r.number === 'XLS-401').status, 'Ready')
        assert.equal(recs.find((r) => r.number === 'XLS-402').status, 'Ready')

        // Test N: cross-file duplicate flagged on second occurrence
        const shared = recs.filter((r) => r.number === 'SHARED-999')
        assert.equal(shared.length, 2)
        assert.equal(shared[0].status, 'Ready')
        assert.equal(shared[1].status, 'Duplicate')

        // Test Q: unauthorized business B cannot read, delete, or confirm business A's batch
        assert.equal((await call(b, 'get', `/invoices/upload/batches/${batchId}`)).status, 404)
        assert.equal(
          (await call(b, 'delete', `/invoices/upload/batches/${batchId}/files/${corruptEntry.id}`))
            .status,
          404,
        )
        assert.equal(
          (
            await call(b, 'post', '/invoices/upload/confirm', {
              batch_id: batchId,
              confirmed: true,
              rows: [{ ...rCsv, confirmed: true }],
            })
          ).status,
          404,
        )

        // Test P: negative amount or opening_paid exceeding total is rejected on confirm
        const badConfirm = await call(a, 'post', '/invoices/upload/confirm', {
          batch_id: batchId,
          confirmed: true,
          rows: [{ ...rCsv, total: '-100', opening_paid: '50', confirmed: true }],
        })
        assert.equal(badConfirm.status, 422)

        const overpaidConfirm = await call(a, 'post', '/invoices/upload/confirm', {
          batch_id: batchId,
          confirmed: true,
          rows: [{ ...rCsv, total: '100', opening_paid: '200', confirmed: true }],
        })
        assert.equal(overpaidConfirm.status, 422)

        // Test O & S: fix missing email/due on FIX-301 and confirm ₹0 paid on PDF-101, then import valid subset
        const rFix = recs.find((r) => r.number === 'FIX-301')
        const validSelection = [
          { ...rPdf1, opening_paid: '0', confirmed: true },
          { ...rPdf2, opening_paid: '0', confirmed: true },
          { ...rCsv, confirmed: true },
          { ...rFix, email: 'fixed@example.invalid', due: '2026-01-25', confirmed: true },
          { ...recs.find((r) => r.number === 'XLS-401'), confirmed: true },
          { ...recs.find((r) => r.number === 'XLS-402'), confirmed: true },
          { ...shared[0], confirmed: true },
        ]

        const confirmRes = await call(a, 'post', '/invoices/upload/confirm', {
          batch_id: batchId,
          request_key: 'confirm-batch-1',
          confirmed: true,
          rows: validSelection,
        })
        assert.equal(confirmRes.status, 201, confirmRes.text)
        assert.equal(confirmRes.body.imported_count, 7)
        assert.equal(confirmRes.body.skipped_duplicates, 0)

        // Test R: repeated confirmation creates zero duplicate invoices
        const repeatWithSameKey = await call(a, 'post', '/invoices/upload/confirm', {
          batch_id: batchId,
          request_key: 'confirm-batch-1',
          confirmed: true,
          rows: validSelection,
        })
        assert.equal(repeatWithSameKey.status, 200, repeatWithSameKey.text)
        assert.equal(repeatWithSameKey.body.imported_count, 0)

        const repeatDifferentKey = await call(a, 'post', '/invoices/upload/confirm', {
          batch_id: batchId,
          request_key: 'confirm-batch-2',
          confirmed: true,
          rows: validSelection,
        })
        assert.equal(repeatDifferentKey.status, 200, repeatDifferentKey.text)
        assert.equal(repeatDifferentKey.body.imported_count, 0)
        assert.equal(repeatDifferentKey.body.skipped_duplicates, 7)

        // Verify persisted records and original PDF attachments in workspace
        const list = (await call(a, 'get', '/invoices')).body
        assert.equal(list.length, 7)
        const pdfDetail = (
          await call(a, 'get', '/invoices/' + list.find((i) => i.number === 'PDF-101').id)
        ).body
        assert.ok(pdfDetail.documents.some((d) => d.kind === 'Original'))

        // Re-uploading SHARED-999 flags workspace duplicate cleanly
        const dupCheck = await a.http
          .post('/api/invoices/upload/preview')
          .set('X-CSRF-Token', a.csrf)
          .attach(
            'files',
            Buffer.from(
              'invoice_number,buyer_name,buyer_email,invoice_date,due_date,total_amount,paid_amount\n' +
                'SHARED-999,Dup Buyer,dup@example.invalid,2026-01-02,2026-01-20,5000,0\n',
            ),
            'reupload.csv',
          )
        assert.equal(dupCheck.status, 200)
        assert.equal(dupCheck.body.records[0].status, 'Duplicate')
        assert.match(dupCheck.body.records[0].duplicate.message, /already exists in your workspace/)
      },
    )

    await t.test(
      'Delete uploaded invoices, documents, individual inbox chats, and clear all',
      async () => {
        const list = (await call(a, 'get', '/invoices')).body
        assert.ok(list.length >= 7)
        const pdfInv = list.find((i) => i.number === 'PDF-101')
        const csvInv = list.find((i) => i.number === 'CSV-201')
        const xlsInv = list.find((i) => i.number === 'XLS-401')

        // Incoming-message fixtures only in the isolated QA database.
        for (const item of [pdfInv, csvInv])
          await query(
            "INSERT INTO emails(business_id,invoice_id,direction,transport,address,subject,body,message_id) VALUES(?,?,'Incoming','Gmail',?,?,?,?)",
            [
              item.business_id,
              item.id,
              item.email,
              'Fixture correspondence',
              'Test buyer reply',
              randomUUID(),
            ],
          )
        assert.equal((await call(a, 'get', '/inbox')).body.length, 2)

        // Unauthorized business B cannot delete A's invoice, document, or inbox chat
        const pdfDetail = (await call(a, 'get', `/invoices/${pdfInv.id}`)).body
        const origDocId = pdfDetail.documents[0].id
        assert.equal((await call(b, 'delete', `/invoices/${pdfInv.id}`)).status, 404)
        assert.equal(
          (await call(b, 'delete', `/invoices/${pdfInv.id}/documents/${origDocId}`)).status,
          404,
        )
        assert.equal((await call(b, 'delete', `/inbox/${pdfInv.id}`)).status, 404)
        assert.equal(
          (await call(b, 'post', '/invoices/bulk-delete', { ids: [pdfInv.id] })).body.deleted,
          0,
        )

        // Delete individual document from invoice
        assert.equal(
          (await call(a, 'delete', `/invoices/${pdfInv.id}/documents/${origDocId}`)).status,
          200,
        )
        assert.equal((await call(a, 'get', `/invoices/${pdfInv.id}`)).body.documents.length, 0)

        // Delete single message, then entire inbox thread on pdfInv
        const msgId = (await call(a, 'get', `/inbox/${pdfInv.id}`)).body.emails[0].id
        assert.equal((await call(a, 'delete', `/inbox/${pdfInv.id}/messages/${msgId}`)).status, 200)
        assert.equal((await call(a, 'get', `/inbox/${pdfInv.id}`)).body.emails.length, 0)
        assert.equal((await call(a, 'delete', `/inbox/${pdfInv.id}`)).status, 200)
        assert.equal((await call(a, 'get', '/inbox')).body.length, 1)

        // Clear all remaining inbox chats while keeping invoices intact
        const clearedAll = await call(a, 'delete', '/inbox')
        assert.equal(clearedAll.status, 200)
        assert.equal(clearedAll.body.cleared, 1)
        assert.equal((await call(a, 'get', '/inbox')).body.length, 0)
        assert.equal((await call(a, 'get', '/invoices')).body.length, 7)

        // Delete single invoice, bulk delete selected, and delete all remaining invoices
        assert.equal((await call(a, 'delete', `/invoices/${pdfInv.id}`)).status, 200)
        assert.equal((await call(a, 'get', `/invoices/${pdfInv.id}`)).status, 404)

        const bulkRes = await call(a, 'post', '/invoices/bulk-delete', {
          ids: [csvInv.id, xlsInv.id],
        })
        assert.equal(bulkRes.status, 200)
        assert.equal(bulkRes.body.deleted, 2)

        const delAllRes = await call(a, 'delete', '/invoices')
        assert.equal(delAllRes.status, 200)
        assert.equal(delAllRes.body.deleted, 4)
        assert.equal((await call(a, 'get', '/invoices')).body.length, 0)
      },
    )
  } finally {
    for (const user of owners) await query('DELETE FROM users WHERE id=?', [user])
    await pool.end()
  }
})
