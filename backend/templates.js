function formatInr(amount) {
  const num = Number(amount || 0)
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: num % 1 ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(num)
}

function testDisclosure(isTest, hi = false) {
  if (!isTest) return ''
  return hi
    ? 'नोट: यह Razorpay Test Mode लेनदेन है। कोई वास्तविक राशि नहीं काटी जाएगी।'
    : 'Razorpay Test Mode — No real money will be deducted.'
}

export function renderEmailTemplate(templateKey, ctx = {}) {
  const hi = String(ctx.language || 'English').toLowerCase() === 'hindi'
  const buyer = String(ctx.buyerName || 'Customer').trim()
  const biz = String(ctx.businessName || 'Receivables Team').trim()
  const invNo = String(ctx.invoiceNumber || '')
  const dueDate = String(ctx.dueDate || '')
  const outstanding = String(ctx.outstanding || '0.00')
  const paidAmount = String(ctx.paidAmount || '0.00')
  const remaining = String(ctx.remainingBalance ?? outstanding)
  const link = ctx.paymentLink || null
  const isTest = Boolean(ctx.isTest || link?.is_test)
  const linkUrl = link?.short_url || ''
  const isTranche = Boolean(link?.is_tranche)

  const linkLines = linkUrl
    ? [
        '',
        link?.demo
          ? hi
            ? 'डेमो भुगतान लिंक (सिम्युलेटेड):'
            : 'Demo payment link (simulated):'
          : hi
            ? 'ऑनलाइन भुगतान लिंक:'
            : 'Secure Razorpay payment link:',
        linkUrl,
        ...(isTranche
          ? [
              hi
                ? `किस्त लिंक राशि: INR ${formatInr(link.amount)} (कुल शेष INR ${formatInr(outstanding)} में से गेटवे सीमा के कारण)`
                : `Installment link amount: INR ${formatInr(link.amount)} toward total balance INR ${formatInr(outstanding)} (per-transaction gateway limit).`,
            ]
          : []),
      ]
    : []

  const testLine = link?.demo ? '' : testDisclosure(isTest, hi)
  const signOff = hi ? ['सादर,', biz] : ['Sincerely,', biz]

  switch (templateKey) {
    case 'friendly_reminder':
    case 'overdue_reminder': {
      const overdueDays = Number(ctx.overdueDays || 0)
      const isFriendly = templateKey === 'friendly_reminder' || ctx.tone === 'Friendly'
      const subject = hi
        ? `भुगतान अनुस्मारक: चालान ${invNo} — INR ${formatInr(outstanding)} शेष`
        : isFriendly
          ? `Friendly Reminder: Invoice ${invNo} — INR ${formatInr(outstanding)} Due`
          : `Payment Reminder: Overdue Invoice ${invNo} — INR ${formatInr(outstanding)}`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `चालान ${invNo} (देय तिथि: ${dueDate}${overdueDays > 0 ? `, ${overdueDays} दिन शेष अवधि के बाद` : ''}) के लिए INR ${formatInr(outstanding)} का भुगतान लंबित है।`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'कृपया सुविधा अनुसार शीघ्र भुगतान करने का अनुरोध है।',
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            overdueDays > 0
              ? `This is a ${isFriendly ? 'gentle' : 'courteous'} reminder that Invoice ${invNo} (due ${dueDate}, currently ${overdueDays} day${overdueDays === 1 ? '' : 's'} overdue) has an outstanding balance of INR ${formatInr(outstanding)}.`
              : `This is a reminder that Invoice ${invNo} (due ${dueDate}) has an outstanding balance of INR ${formatInr(outstanding)}.`,
            ...(ctx.hasOriginalPdf ? ['We have attached the invoice PDF for your reference.'] : []),
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'Please let us know once the payment is completed.',
            '',
            ...signOff,
          ]
      return {
        kind: 'Reminder',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: overdueDays > 0 ? `Invoice ${invNo} is ${overdueDays} days overdue and eligible for reminder.` : `Routine reminder for Invoice ${invNo}.`,
      }
    }

    case 'invoice_resend': {
      const subject = hi
        ? `चालान प्रति: ${invNo} — INR ${formatInr(outstanding)} देय`
        : `Invoice Copy: ${invNo} — INR ${formatInr(outstanding)} Due`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `आपके अनुरोध के अनुसार चालान ${invNo} (देय तिथि: ${dueDate}, शेष राशि: INR ${formatInr(outstanding)}) की मूल प्रति संलग्न है।`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            `Thank you for your message. Please find attached the original copy of Invoice ${invNo} (due ${dueDate}), with a current remaining balance of INR ${formatInr(outstanding)}.`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'Please let us know if you need any other details.',
            '',
            ...signOff,
          ]
      return {
        kind: 'Document',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: `Buyer explicitly requested a copy of invoice ${invNo}.`,
      }
    }

    case 'payment_link_share': {
      const subject = hi
        ? `भुगतान लिंक: चालान ${invNo} — INR ${formatInr(outstanding)}`
        : `Payment Link: Invoice ${invNo} — INR ${formatInr(outstanding)}`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `आपके अनुरोध के अनुसार चालान ${invNo} (कुल शेष: INR ${formatInr(outstanding)}) के ऑनलाइन भुगतान के लिए आधिकारिक Razorpay लिंक नीचे दिया गया है:`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            `As requested, please use the official Razorpay payment link below to settle Invoice ${invNo} (remaining balance: INR ${formatInr(outstanding)}):`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'Receipt verification updates automatically once the payment succeeds.',
            '',
            ...signOff,
          ]
      return {
        kind: 'PaymentLink',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: `Buyer requested an online Razorpay payment link for Invoice ${invNo}.`,
      }
    }

    case 'partial_payment_ack': {
      const subject = hi
        ? `आंशिक भुगतान रसीद: चालान ${invNo} — INR ${formatInr(remaining)} शेष`
        : `Payment Acknowledgement: Partial Payment Received for Invoice ${invNo} (INR ${formatInr(remaining)} remaining)`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `चालान ${invNo} के लिए INR ${formatInr(paidAmount)} का सत्यापित भुगतान प्राप्त हो गया है।`,
            `वर्तमान शेष राशि: INR ${formatInr(remaining)}।`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'आपके सहयोग के लिए धन्यवाद।',
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            `Thank you for your verified payment of INR ${formatInr(paidAmount)}${ctx.method ? ` via ${ctx.method}` : ''} toward Invoice ${invNo}.`,
            `Remaining balance on Invoice ${invNo}: INR ${formatInr(remaining)}.`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            'We appreciate your prompt payment.',
            '',
            ...signOff,
          ]
      return {
        kind: 'Acknowledgement',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: `Verified partial payment of INR ${paidAmount} recorded; remaining balance INR ${remaining}.`,
      }
    }

    case 'full_payment_ack': {
      const subject = hi
        ? `भुगतान पूर्ण: चालान ${invNo} — धन्यवाद`
        : `Payment Receipt & Thank You: Invoice ${invNo} Settled`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `चालान ${invNo} के लिए INR ${formatInr(paidAmount)} का सत्यापित भुगतान प्राप्त हो गया है। चालान अब पूर्णतः चुकता है (शेष राशि: INR 0.00)।`,
            ...(testLine ? ['', testLine] : []),
            '',
            'आपके व्यवसाय और समय पर भुगतान के लिए धन्यवाद।',
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            `Thank you! We confirm receipt of your verified payment of INR ${formatInr(paidAmount)}${ctx.method ? ` via ${ctx.method}` : ''} for Invoice ${invNo}.`,
            `Invoice ${invNo} is now settled in full with a remaining balance of INR 0.00, and routine reminders have been closed.`,
            ...(testLine ? ['', testLine] : []),
            '',
            'We appreciate your business.',
            '',
            ...signOff,
          ]
      return {
        kind: 'Acknowledgement',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: `Verified payment of INR ${paidAmount} settled Invoice ${invNo} in full (INR 0.00 remaining).`,
      }
    }

    case 'payment_pending_notice': {
      return {
        kind: 'Clarification',
        subject: `Payment Verification In Progress: Invoice ${invNo}`,
        body: [
          `Dear ${buyer},`,
          '',
          `Our payment gateway indicates a pending transaction for Invoice ${invNo} (balance INR ${formatInr(outstanding)}). You do not need to pay again while Razorpay completes verification.`,
          ...(testLine ? ['', testLine] : []),
          '',
          ...signOff,
        ].join('\n'),
        reason: `Notify buyer that Razorpay verification is currently pending on Invoice ${invNo}.`,
      }
    }

    case 'payment_failed_assistance': {
      return {
        kind: 'PaymentLink',
        subject: `Payment Retry Link: Invoice ${invNo} — INR ${formatInr(outstanding)}`,
        body: [
          `Dear ${buyer},`,
          '',
          `A recent payment attempt for Invoice ${invNo} did not succeed${ctx.failureReason ? ` (${ctx.failureReason})` : ''}, so the balance of INR ${formatInr(outstanding)} remains open.`,
          ...linkLines,
          ...(testLine ? ['', testLine] : []),
          '',
          ...signOff,
        ].join('\n'),
        reason: `Provide retry assistance after failed Razorpay payment on Invoice ${invNo}.`,
      }
    }

    case 'commitment_confirmation': {
      return {
        kind: 'Clarification',
        subject: `Payment Date Noted: Invoice ${invNo} — INR ${formatInr(ctx.promisedAmount || outstanding)}`,
        body: [
          `Dear ${buyer},`,
          '',
          `Thank you for confirming payment of INR ${formatInr(ctx.promisedAmount || outstanding)} on ${ctx.promisedOn || 'the agreed date'} for Invoice ${invNo}.`,
          ...linkLines,
          ...(testLine ? ['', testLine] : []),
          '',
          ...signOff,
        ].join('\n'),
        reason: `Confirm buyer's clear payment commitment on Invoice ${invNo}.`,
      }
    }

    case 'balance_enquiry': {
      const subject = hi
        ? `चालान ${invNo} बकाया विवरण — INR ${formatInr(outstanding)}`
        : `Outstanding Balance Summary: Invoice ${invNo} — INR ${formatInr(outstanding)}`
      const lines = hi
        ? [
            `प्रिय ${buyer},`,
            '',
            `आपके अनुरोध के अनुसार, चालान ${invNo} (देय तिथि: ${ctx.dueDate || '-'}) पर वर्तमान सत्यापित बकाया राशि INR ${formatInr(outstanding)} है।`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            ...signOff,
          ]
        : [
            `Dear ${buyer},`,
            '',
            `As per our verified ledger, the current outstanding balance on Invoice ${invNo} (due ${ctx.dueDate || '-'}) is INR ${formatInr(outstanding)}.`,
            ...linkLines,
            ...(testLine ? ['', testLine] : []),
            '',
            ...signOff,
          ]
      return {
        kind: 'Clarification',
        subject,
        body: lines.join('\n').slice(0, 6000),
        reason: `Answer buyer balance enquiry from verified ledger (INR ${formatInr(outstanding)}).`,
      }
    }

    default: {
      return {
        kind: 'Clarification',
        subject: `Follow-up Regarding Invoice ${invNo} — INR ${formatInr(outstanding)}`,
        body: [
          `Dear ${buyer},`,
          '',
          `Thank you for your reply regarding Invoice ${invNo} (remaining balance: INR ${formatInr(outstanding)}). Could you please confirm your payment update or let us know if you need any assistance?`,
          ...(testLine ? ['', testLine] : []),
          '',
          ...signOff,
        ].join('\n'),
        reason: `Routine clarification regarding Invoice ${invNo}.`,
      }
    }
  }
}
