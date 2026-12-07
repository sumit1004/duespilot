import { makePDF } from '../backend/files.js'
import { today, shiftDate } from '../backend/domain.js'
export { workspace } from '../backend/workspace.js'
export const samples = [
  ['Forma Studio', '68400', -18],
  ['Olive & Oak', '42800', -9],
  ['Meridian Works', '96500', -23],
  ['Papertrail Co.', '27500', 5],
  ['Kite Collective', '58000', -12],
  ['Terrace Supply', '72500', -4],
  ['Field Office', '34000', 9],
  ['Canvas House', '49500', -6],
  ['Eastbank Press', '36000', -2],
]
export async function samplePDF(v) {
  return makePDF('Invoice ' + v.number, [
    [
      'Northline Studio | Fictional sample',
      [
        'Invoice number: ' + v.number,
        'Buyer: ' + v.buyer,
        'Email: ' + v.email,
        'Invoice date: ' + v.issued,
        'Due date: ' + v.due,
        'Total INR: ' + v.total,
      ],
    ],
  ])
}
export function sampleRow(n) {
  const [buyer, total, offset] = samples[n]
  return {
    number: 'NL-' + (1042 + n),
    buyer,
    email: 'accounts' + (n + 1) + '@example.invalid',
    issued: shiftDate(today(), -35),
    due: shiftDate(today(), offset),
    total,
    opening_paid: '0',
    confirmed: true,
  }
}
