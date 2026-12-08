import { cents, decimal, lateDays } from '../backend/domain.js'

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
console.log(
  JSON.stringify({
    operation: 'money-and-date helpers',
    iterations: samples * 100,
    unit: 'ms',
    median: percentile(0.5),
    p95: percentile(0.95),
    errors: 0,
  }),
)
