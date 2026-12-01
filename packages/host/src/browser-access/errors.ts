import { HostError } from '../host-error.js'

/** Why `loopzero-host/browser-access` refused something. Stable and machine-readable. */
export type BrowserAccessErrorCode =
  | 'invalid_option'
  | 'store_unreadable'
  | 'store_malformed'
  | 'rate_limited'
  | 'too_many_pending'
  | 'telegram_api_failed'

/**
 * A browser-access failure: a bad option at construction, a session file that cannot be used, a
 * pairing request refused by a limit, or a Telegram Bot API call that failed. The message never
 * holds a credential, a pairing code, a bot token or Telegram `initData`.
 */
export class BrowserAccessError extends HostError {
  declare readonly code: BrowserAccessErrorCode
  /** For `rate_limited`: how long until the limit lifts, in milliseconds. */
  readonly retryAfterMs: number | undefined

  constructor(
    code: BrowserAccessErrorCode,
    message: string,
    options?: { cause?: unknown; retryAfterMs?: number },
  ) {
    super(code, message, options)
    this.name = 'BrowserAccessError'
    this.retryAfterMs = options?.retryAfterMs
  }
}
