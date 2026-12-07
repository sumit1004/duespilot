import { sampleRow, samplePDF } from '../../tests/fixtures.js'
import { pool } from '../db.js'
import { mkdir, writeFile } from 'node:fs/promises'
try {
  const dir = new URL('../../frontend/public/samples/', import.meta.url)
  await mkdir(dir, { recursive: true })
  const v = sampleRow(0)
  await writeFile(new URL('sample-invoice.pdf', dir), await samplePDF(v))
  await writeFile(
    new URL('invoices.csv', dir),
    'number,buyer,email,issued,due,total,opening_paid,currency,notes\r\n' +
      [0, 1, 2]
        .map((n) => {
          const r = sampleRow(n)
          return [
            r.number,
            r.buyer,
            r.email,
            r.issued,
            r.due,
            r.total,
            0,
            'INR',
            'Fictional sample',
          ].join(',')
        })
        .join('\r\n') +
      '\r\n',
  )
  console.log('Sample documents written.')
} finally {
  await pool.end()
}
