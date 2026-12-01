import { HostError } from '../host-error.js'

/** Why `loopzero-host/visitor-access` refused something. Stable and machine-readable. */
export type VisitorAccessErrorCode =
  | 'invalid_option'
  | 'invalid_email'
  | 'invalid_duration'
  | 'cloudflare_unreachable'
  | 'cloudflare_rejected'
  | 'cloudflare_malformed'
  | 'policy_ambiguous'
  | 'store_unreadable'
  | 'store_malformed'

/**
 * A visitor-access failure: a bad option or input, a Cloudflare API call that failed, or a grants
 * file that cannot be used. The message never holds the API token.
 */
export class VisitorAccessError extends HostError {
  declare readonly code: VisitorAccessErrorCode

  constructor(code: VisitorAccessErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'VisitorAccessError'
  }
}

/** One entry of a Cloudflare API v4 error body's `errors` list. */
export interface CloudflareApiErrorDetail {
  readonly code: number
  readonly message: string
  readonly documentation_url?: string
  readonly source?: { readonly pointer?: string }
}

/**
 * The Cloudflare API answered with `success: false` or an HTTP error. `status` is the HTTP status
 * and `errors` the body's `errors` list (`[{ code, message }]`), empty when the body had none.
 */
export class CloudflareApiError extends VisitorAccessError {
  readonly status: number
  readonly errors: readonly CloudflareApiErrorDetail[]
  /** `GET /accounts/<id>/access/policies`: the method and path, never the token. */
  readonly operation: string

  constructor(operation: string, status: number, errors: readonly CloudflareApiErrorDetail[]) {
    const detail =
      errors.length === 0
        ? 'no error detail in the body'
        : errors.map((error) => `[${error.code}] ${error.message}`).join('; ')
    super('cloudflare_rejected', `Cloudflare refused ${operation} (HTTP ${status}): ${detail}`)
    this.name = 'CloudflareApiError'
    this.status = status
    this.errors = errors
    this.operation = operation
  }
}
