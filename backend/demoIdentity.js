function keyPart(value) {
  return String(value).replace(/[^a-z0-9_-]/gi, '-').slice(0, 40)
}

export function demoProviderAccount(businessId) {
  return `demo-sandbox-${Number(businessId)}`
}

export function demoProviderPaymentId(businessId, key) {
  return `demo-${Number(businessId)}-${keyPart(key)}`.slice(0, 64)
}

export function demoExternalReference(businessId, key) {
  return `DEMO-${Number(businessId)}-${keyPart(key)}`.slice(0, 96)
}
