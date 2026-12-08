import { AxeBuilder } from '@axe-core/playwright'

// Report rule names and selectors only. HTML, form values and URL tokens stay in the browser.
export async function auditPage(page, name, errors) {
  const { violations, incomplete } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  for (const { id, nodes } of violations) {
    errors.push(
      `${name} ${id}: ${nodes.length} (${nodes
        .slice(0, 4)
        .map((n) => n.target)
        .join(', ')})`,
    )
  }
  console.log(
    name,
    'axe violations:',
    violations.length,
    'review:',
    incomplete.map((rule) => rule.id).join(', ') || 'none',
  )
}

export function observeRequests(page, errors) {
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText
    // A navigation can cancel an in-flight refresh or a download.
    if (reason !== 'net::ERR_ABORTED') errors.push(`${request.resourceType()} failed: ${reason}`)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) {
      errors.push(
        `${response.request().resourceType()} HTTP ${response.status()} on ${new URL(response.url()).pathname}`,
      )
    }
  })
}
