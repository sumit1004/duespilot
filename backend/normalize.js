const QUOTE_SPLIT_PATTERNS = [
  /\r?\n\s*On\s+.{5,140}\bwrote:\s*(?:\r?\n|$)/i,
  /\r?\n\s*-{2,}\s*Original Message\s*-{2,}\s*(?:\r?\n|$)/i,
  /\r?\n\s*-{2,}\s*Forwarded message\s*-{2,}\s*(?:\r?\n|$)/i,
  /\r?\n\s*Begin forwarded message:\s*(?:\r?\n|$)/i,
  /\r?\n\s*From:\s+[^\r\n]+\r?\n(?:Sent|Date):\s+[^\r\n]+/i,
  /\r?\n\s*_{6,}\s*\r?\n\s*From:\s+/i,
]

const SIGNATURE_PATTERNS = [
  /\r?\n--\s*\r?\n/,
  /\r?\n\s*Sent from my (?:iPhone|iPad|Android|Pixel|Samsung|mobile device)[^\r\n]*/i,
  /\r?\n\s*Get Outlook for (?:iOS|Android|Windows)[^\r\n]*/i,
]

export function stripUnsafeHtmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<blockquote[\s\S]*$/gi, '')
    .replace(/<div[^>]*class=["'][^"']*gmail_quote[^"']*["'][\s\S]*$/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function normalizeEmailContent({ body = '', html = '' } = {}) {
  const raw = String(body || '').trim() || stripUnsafeHtmlToText(html)
  if (!raw) return { cleanText: '', quotedText: '', hasQuoted: false }

  let splitIdx = -1
  for (const pat of QUOTE_SPLIT_PATTERNS) {
    const m = pat.exec(raw)
    if (m && (splitIdx === -1 || m.index < splitIdx)) {
      splitIdx = m.index
    }
  }

  let head = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw
  let tail = splitIdx >= 0 ? raw.slice(splitIdx).trim() : ''

  // Strip consecutive plain-text '>' quote blocks at the end while keeping quoted text for expand toggle
  const lines = head.split(/\r?\n/)
  let firstQuoteBlock = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*>/.test(lines[i])) {
      if (firstQuoteBlock === -1) firstQuoteBlock = i
    } else if (lines[i].trim()) {
      firstQuoteBlock = -1
    }
  }
  if (firstQuoteBlock > 0) {
    const quoteLines = lines.slice(firstQuoteBlock).join('\n').trim()
    head = lines.slice(0, firstQuoteBlock).join('\n')
    tail = [quoteLines, tail].filter(Boolean).join('\n\n')
  } else if (firstQuoteBlock === 0 && lines.every((l) => !l.trim() || /^\s*>/.test(l))) {
    // Only quoted lines present
    tail = [head.trim(), tail].filter(Boolean).join('\n\n')
    head = ''
  }

  // Collapse trailing signatures cleanly into quoted/collapsed section
  for (const sigPat of SIGNATURE_PATTERNS) {
    const m = sigPat.exec(head)
    if (m && m.index > 0) {
      const sigPart = head.slice(m.index).trim()
      head = head.slice(0, m.index)
      tail = [sigPart, tail].filter(Boolean).join('\n\n')
    }
  }

  const cleanText = head.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const quotedText = tail.trim()
  return {
    cleanText: cleanText || (!quotedText ? '' : raw.slice(0, 600).trim()),
    quotedText,
    hasQuoted: Boolean(quotedText),
  }
}

export function detectAutomatedEmail({ subject = '', body = '', address = '', headers = {} } = {}) {
  const subj = String(subject || '')
  const clean = normalizeEmailContent({ body }).cleanText
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers || {}).map(([k, v]) => [String(k).toLowerCase(), String(v || '').toLowerCase()]),
  )

  const autoSubmitted = lowerHeaders['auto-submitted'] || ''
  if (autoSubmitted && autoSubmitted !== 'no') {
    return { automated: true, kind: 'auto_submitted', reason: `Auto-Submitted header (${autoSubmitted})` }
  }
  if (lowerHeaders['x-auto-response-suppress'] || lowerHeaders['x-autoreply'] || lowerHeaders['x-autorespond']) {
    return { automated: true, kind: 'auto_reply', reason: 'Automated responder email header detected.' }
  }
  if (['bulk', 'list', 'junk', 'auto_reply'].includes(lowerHeaders['precedence'] || '') || lowerHeaders['list-id']) {
    return { automated: true, kind: 'mailing_list', reason: 'Mailing list or bulk message detected.' }
  }
  if (/^(mailer-daemon|postmaster|noreply|no-reply|bounce)@/i.test(String(address || '').trim())) {
    return { automated: true, kind: 'bounce_sender', reason: 'System bounce or no-reply sender.' }
  }
  if (/(delivery status notification|undelivered mail returned|mail delivery subsystem|delivery delayed|failure notice|returned mail)/i.test(subj)) {
    return { automated: true, kind: 'delivery_failure', reason: 'Delivery failure notification detected.' }
  }
  if (/^(automatic reply|auto-?reply|out of office|ooo|vacation reply)\b/i.test(subj) || /\b(out of the office|on vacation|away from (my )?(desk|office)|auto-?generated response)\b/i.test(clean)) {
    return { automated: true, kind: 'out_of_office', reason: 'Out-of-office or automatic response detected.' }
  }
  return { automated: false, kind: null, reason: '' }
}

export function isClosingAcknowledgementOnly(cleanText) {
  const t = String(cleanText || '').trim()
  if (!t || t.length > 140) return false
  const phrase = '(?:thank you(?: very much)?|thanks(?: a lot)?|many thanks|ok|okay|noted|got it|received|acknowledged|receipt received|thank you for the receipt|thanks for confirming|will do|sure thanks)'
  return new RegExp(`^${phrase}(?:[,\\s]+${phrase})*[.!\\s]*$`, 'i').test(t)
}

export function compactInvoiceContext(i, s, targetEmailId = null) {
  const recentEmails = (i.emails || []).slice(0, 5).map((e) => {
    const clean = e.normalized_body || normalizeEmailContent({ body: e.body }).cleanText
    return {
      id: e.id,
      direction: e.direction,
      at: e.created_at,
      subject: String(e.subject || '').slice(0, 140),
      text: String(clean || '').slice(0, e.id === targetEmailId ? 1400 : 450),
    }
  })
  const activeLink = (i.payment_links || []).find((l) => ['created', 'partially_paid'].includes(l.status))
  const openTasks = (i.followup_tasks || [])
    .filter((t) => t.state === 'Pending')
    .slice(0, 6)
    .map((t) => ({ kind: t.kind, due: t.due, detail: String(t.detail || '').slice(0, 220) }))
  const commitments = (i.payment_commitments || [])
    .slice(0, 4)
    .map((c) => ({ amount: c.amount, promised_on: c.promised_on, state: c.state }))

  return {
    number: i.number,
    buyerName: i.buyer,
    total: i.total,
    openingPaid: i.opening_paid,
    verifiedPaid: i.is_test ? i.test_recovered : i.net_recovered,
    outstanding: i.outstanding,
    due: i.due,
    overdueDays: i.overdue,
    financial: i.financial,
    recovery: i.recovery,
    isTest: Boolean(i.is_test),
    paused: Boolean(i.paused),
    disputed: Boolean(i.disputed),
    pendingDraft: Boolean(i.pending),
    hasOriginalPdf: (i.documents || []).some((d) => d.kind === 'Original'),
    activeLink: activeLink
      ? {
          id: activeLink.provider_payment_link_id,
          shortUrl: activeLink.short_url,
          amount: activeLink.amount,
          status: activeLink.status,
          isTranche: Boolean(activeLink.is_tranche),
        }
      : null,
    openTasks,
    commitments,
    recentEmails,
    preferences: { tone: s.tone, language: s.language },
  }
}
