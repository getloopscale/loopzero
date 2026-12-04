import { HostError } from '../host-error.js'

/**
 * Why Web Push refused or failed. `code` is one of: `invalid_subscription` (an endpoint or key a
 * browser sent is not usable), `invalid_option`, `key_file` (the VAPID key file cannot be read,
 * written or trusted), `store_file` (the subscriptions file is not one), `too_many_subscriptions`,
 * `payload_too_large` (the message does not fit one push record), `decrypt_failed`.
 */
export class WebPushError extends HostError {
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'WebPushError'
  }
}
