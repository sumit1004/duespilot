import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const installedVersion = require('whatsapp-web.js/package.json').version
const EXPECTED_VERSION = '1.34.8'
const PATCH_MARK = Symbol('duespilotFrameLifecycleGuard')

export function isRecoverableFrameError(error) {
  const message = String(error?.message || error || '')
  return /detached frame|execution context was destroyed|target closed|session closed|page has been closed|protocol error.*target/i.test(message)
}

function pageIsUsable(page) {
  if (!page) return false
  try {
    return typeof page.isClosed !== 'function' || !page.isClosed()
  } catch {
    return false
  }
}

function frameIsStale(frame) {
  try {
    return typeof frame?.isDetached === 'function' && frame.isDetached()
  } catch {
    return true
  }
}

function reportAsyncCallbackError(client, error) {
  const event = isRecoverableFrameError(error) ? 'dp_frame_error' : 'dp_provider_error'
  if (typeof client?.emit === 'function' && client.emit(event, error)) return
  // The adapter must not turn an asynchronous provider failure into an
  // unhandled rejection when DuesPilot is not listening (for example during
  // library-level tests). Keep the failure visible to the operator.
  console.error(`WhatsApp Web asynchronous ${event}:`, String(error?.message || error || 'unknown error'))
}

export function installFramenavigatedGuard(ClientClass, { version = installedVersion } = {}) {
  if (version !== EXPECTED_VERSION) {
    throw new Error(`Unsupported whatsapp-web.js compatibility patch version: ${version || 'unknown'}. Expected ${EXPECTED_VERSION}.`)
  }
  const prototype = ClientClass?.prototype
  const original = prototype?._registerFramenavigatedHandler
  if (typeof original !== 'function') {
    throw new Error('whatsapp-web.js framenavigated handler is unavailable; refusing an unverified compatibility patch.')
  }
  if (original[PATCH_MARK]) return false
  const source = String(original)
  if (!source.includes('framenavigated') || !source.includes('this.pupPage.evaluate') || !source.includes('this.inject')) {
    throw new Error('whatsapp-web.js framenavigated handler changed; refusing an unverified compatibility patch.')
  }

  const guarded = function registerFramenavigatedHandlerWithLifecycleGuard() {
    if (this._framenavigatedRegistered) return
    this._framenavigatedRegistered = true
    const registeredPage = this.pupPage
    registeredPage.on('framenavigated', async (frame) => {
      try {
        if (frameIsStale(frame) || !this._dpDuesPilotActive || this.pupPage !== registeredPage || !pageIsUsable(registeredPage)) return
        if (typeof frame?.parentFrame === 'function' && frame.parentFrame() !== null) return
        const isLogout = frame.url().includes('post_logout=1') || this.lastLoggedOut
        if (isLogout) {
          this.emit('disconnected', 'LOGOUT')
          await this.authStrategy.logout()
          await this.authStrategy.beforeBrowserInitialized()
          await this.authStrategy.afterBrowserInitialized()
          this.lastLoggedOut = false
        }

        if (!this._dpDuesPilotActive || this.pupPage !== registeredPage || !pageIsUsable(registeredPage)) return
        const storeAvailable = await registeredPage.evaluate(() => typeof globalThis.WWebJS !== 'undefined')
        if (!isLogout && storeAvailable) return
        if (!this._dpDuesPilotActive || this.pupPage !== registeredPage || !pageIsUsable(registeredPage)) return

        if (!this._dpReinjectPromise) {
          this._dpReinjectPromise = Promise.resolve()
            .then(() => this.inject())
            .finally(() => {
              this._dpReinjectPromise = null
            })
        }
        await this._dpReinjectPromise
      } catch (error) {
        reportAsyncCallbackError(this, error)
      }
    })
  }
  guarded[PATCH_MARK] = true
  guarded.compatibilityVersion = EXPECTED_VERSION
  prototype._registerFramenavigatedHandler = guarded
  return true
}

export const whatsappWebCompatibility = {
  installedVersion,
  expectedVersion: EXPECTED_VERSION,
}
