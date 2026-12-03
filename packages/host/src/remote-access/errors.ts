import { HostError } from '../host-error.js'

/** Why `loopzero-host/remote-access` refused something. Stable and machine-readable. */
export type RemoteAccessHostErrorCode =
  | 'invalid_option'
  | 'guest_sandbox_unavailable'
  | 'unknown_role'
  | 'read_only'

/** A remote-access failure in the host: a bad option, a role no policy names, a guest without a sandbox, or a write by a read-only member. */
export class RemoteAccessHostError extends HostError {
  declare readonly code: RemoteAccessHostErrorCode

  constructor(code: RemoteAccessHostErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'RemoteAccessHostError'
  }
}

/**
 * A guest's turn needs a container sandbox and none is usable. There is no fallback to the host:
 * the turn is refused, and the message says what is missing.
 */
export class RemoteGuestSandboxUnavailableError extends RemoteAccessHostError {
  constructor(
    message: string,
    readonly backend: string,
    options?: { cause?: unknown },
  ) {
    super('guest_sandbox_unavailable', message, options)
    this.name = 'RemoteGuestSandboxUnavailableError'
  }
}

/**
 * A member whose role is read-only (a `viewer`) tried to change something through the tunnel: send
 * a message, approve a tool, run a turn or a worker, or call any write route. Nothing was done.
 */
export class RemoteReadOnlyError extends RemoteAccessHostError {
  constructor(
    message: string,
    readonly role: string,
    readonly action: string,
  ) {
    super('read_only', message)
    this.name = 'RemoteReadOnlyError'
  }
}
