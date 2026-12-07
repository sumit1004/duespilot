import { requireThat } from '../db.js'
import { templates } from './domain.js'

const kinds = {
  'welcome message': 'welcome',
  'meeting reminder': 'meeting',
  'holiday announcement': 'holiday',
  'work reminder': 'deadline',
  'work deadline reminder': 'deadline',
  'salary update': 'salary',
  'salary payment confirmation': 'confirmation',
  'general announcement': 'general',
}
function recipients(text, workers) {
  const label = text.trim().replace(/[.!]$/, '').toLowerCase()
  if (/^all (?:active )?(?:workers|employees|staff)$/.test(label)) return workers.map((w) => w.id)
  const department = label.match(/^(?:the )?(.+?) department$/)?.[1]
  if (department)
    return workers.filter((w) => w.department.toLowerCase() === department).map((w) => w.id)
  const exact = workers.filter((w) => [w.name, w.code].some((x) => x.toLowerCase() === label))
  const matches = exact.length
    ? exact
    : workers.filter((w) => w.name.toLowerCase().split(/\s+/)[0] === label)
  requireThat(
    matches.length === 1,
    422,
    'Specify one unique worker, a named department, or all workers.',
  )
  return matches.map((w) => w.id)
}
function schedule(text, now) {
  const match =
    /\b(?:for|on)\s+(today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|\d{4}-\d{2}-\d{2})\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(
      text,
    )
  requireThat(match, 422, 'Include a date or weekday and a time, for example Monday at 10 AM.')
  const [, day, h, m = '00', ampm] = match
  let hour = Number(h)
  requireThat(
    Number(m) < 60 && (ampm ? hour >= 1 && hour <= 12 : hour < 24),
    422,
    'Enter a valid time.',
  )
  if (ampm) hour = (hour % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0)
  const d = new Date(now.slice(0, 10) + 'T12:00Z')
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const index = weekdays.indexOf(day.toLowerCase())
  if (index >= 0) d.setUTCDate(d.getUTCDate() + ((index - d.getUTCDay() + 7) % 7))
  if (day.toLowerCase() === 'tomorrow') d.setUTCDate(d.getUTCDate() + 1)
  const time = 'T' + String(hour).padStart(2, '0') + ':' + m
  if (index >= 0 && d.toISOString().slice(0, 10) + time <= now) d.setUTCDate(d.getUTCDate() + 7)
  return {
    text: text.replace(match[0], '').trim(),
    at: (/^\d/.test(day) ? day : d.toISOString().slice(0, 10)) + time,
  }
}
export function readInstruction(instruction, workers, now) {
  requireThat(
    !/\b(except|excluding|unless|only if|do not|don't|instead|but|every other|each|repeat|every|if)\b/i.test(
      instruction,
    ),
    422,
    'Use the recipient selector or reminder form for conditional or repeating instructions.',
  )
  let text = instruction.trim().replace(/[.!]$/, ''),
    at = ''
  if (/^schedule\b/i.test(text)) ({ text, at } = schedule(text, now))
  const direct = text.match(/^notify\s+(.+?)\s+about\s+(.+)$/i)
  const action = text.match(/^(?:send|schedule)\s+(?:a |an |the )?(.+?)\s+to\s+(.+)$/i)
  requireThat(
    direct || action,
    422,
    'Specify the recipients and message, for example “Send a meeting reminder to all workers”.',
  )
  const ids = recipients(direct ? direct[1] : action[2], workers)
  requireThat(ids.length, 422, 'No matching workers in this workspace.')
  const phrase = (direct ? direct[2] : action[1]).trim(),
    template = kinds[phrase.toLowerCase()]
  if (template) return { ids, at, title: phrase, body: '', template }
  if (direct) return { ids, at, title: 'Worker notification', body: phrase, template: 'general' }
  return { ids, at, phrase }
}
export function checkedInterpretation(plan, phrase) {
  requireThat(
    plan && !plan.question && Object.hasOwn(templates, plan.template),
    422,
    plan?.question || 'Specify a message or choose a standard template.',
  )
  const body = String(plan.body || '').trim()
  requireThat(
    !body || phrase.includes(body),
    422,
    'Enter the exact message in the notification composer.',
  )
  return { body, title: phrase.slice(0, 160), template: plan.template }
}
