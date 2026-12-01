import { HostError } from '../host-error.js'

/** Why `loopzero-host/portals` refused something. Stable and machine-readable. */
export type PortalErrorCode =
  | 'invalid_option'
  | 'invalid_input'
  | 'target_not_allowed'
  | 'unknown_portal'
  | 'too_many_portals'
  | 'listen_failed'

/**
 * A portal failure: a bad option at construction, an open request naming a port or target the
 * allowlist does not hold, an id no portal has, or a listener that could not bind. The message never
 * holds a ticket or a portal credential.
 */
export class PortalError extends HostError {
  declare readonly code: PortalErrorCode

  constructor(code: PortalErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'PortalError'
  }
}
