import { HostError } from '../host-error.js'

/** Why session sharing refused a request. Stable, machine-readable. */
export type SessionShareErrorCode =
  | 'invalid_options'
  | 'invalid_snapshot'
  | 'empty_session'
  | 'invalid_ttl'

/**
 * Session sharing refused a request: options it cannot work with, or a snapshot that does not
 * have the published shape. The message names the field and what was expected.
 */
export class SessionShareError extends HostError {
  declare readonly code: SessionShareErrorCode

  constructor(code: SessionShareErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'SessionShareError'
  }
}
