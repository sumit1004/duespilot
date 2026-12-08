import { cents, decimal, lateDays } from '../backend/domain.js'
import { randomBytes } from 'node:crypto'

process.env.NODE_ENV ||= 'test'
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex')
process.env.COOKIE_SECURE ||= 'false'
process.env.FRONTEND_URL ||= 'http://localhost:5173'

const samples = 1000
const timings = []
for (let i = 0; i < samples; i++) {
  const start = process.hrtime.bigint()
  for (let j = 0; j < 100; j++) {
    cents('1234567890.12')
    decimal(123456789012n)
    lateDays('2026-01-01', '2026-01-31')
  }
  timings.push(Number(process.hrtime.bigint() - start) / 1e6)
}
timings.sort((a, b) => a - b)
const percentile = (p) => timings[Math.min(timings.length - 1, Math.floor(timings.length * p))]
const { createApp } = await import('../backend/server.js')
const server = await new Promise((resolve) => {
  const instance = createApp().listen(0, '127.0.0.1', () => resolve(instance))
})
const address = server.address()
const httpTimings = []
let httpErrors = 0
for (let i = 0; i < 100; i++) {
  const start = process.hrtime.bigint()
  const response = await fetch(`http://127.0.0.1:${address.port}/health/live`)
  httpTimings.push(Number(process.hrtime.bigint() - start) / 1e6)
  if (!response.ok) httpErrors += 1
}
server.close()
httpTimings.sort((a, b) => a - b)
const httpPercentile = (p) => httpTimings[Math.min(httpTimings.length - 1, Math.floor(httpTimings.length * p))]
console.log(JSON.stringify({
  operation: 'money-and-date helpers',
  iterations: samples * 100,
  unit: 'ms',
  median: percentile(0.5),
  p95: percentile(0.95),
  errors: 0,
}))
console.log(JSON.stringify({
  operation: 'Express health endpoint',
  iterations: httpTimings.length,
  unit: 'ms',
  median: httpPercentile(0.5),
  p95: httpPercentile(0.95),
  errors: httpErrors,
}))
