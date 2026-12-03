/** Base class for every error loopzero-remote throws. `code` is stable and machine-readable. */
export class RemoteAccessError extends Error {
  readonly code: string

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'RemoteAccessError'
    this.code = code
  }
}

/** A value received or read does not have the shape the protocol defines. `field` names it. */
export class RemoteProtocolError extends RemoteAccessError {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super('REMOTE_PROTOCOL', message)
    this.name = 'RemoteProtocolError'
  }
}

/** A recovery kit that does not decode, or that belongs to another instance. */
export class RemoteRecoveryKitError extends RemoteAccessError {
  constructor(
    message: string,
    readonly reason: 'malformed' | 'checksum' | 'version' | 'other_instance',
  ) {
    super('REMOTE_RECOVERY_KIT', message)
    this.name = 'RemoteRecoveryKitError'
  }
}

/** Why a server binding was refused. */
export type BindingRefusal =
  | 'bad_shape'
  | 'bad_signature'
  | 'root_mismatch'
  | 'instance_mismatch'
  | 'stale_binding'
  | 'server_key_mismatch'
  | 'bad_handoff'

/** A server binding that does not verify against the pin a client holds. */
export class RemoteBindingError extends RemoteAccessError {
  constructor(
    message: string,
    readonly reason: BindingRefusal,
  ) {
    super('REMOTE_BINDING', message)
    this.name = 'RemoteBindingError'
  }
}

/**
 * No relay was chosen. There is no silent default: the app names its own relay (`relayUrl`) or opts
 * in to the third-party development relays with `'n0-public'`.
 */
export class RemoteRelayRequiredError extends RemoteAccessError {
  constructor(message: string) {
    super('REMOTE_RELAY_REQUIRED', message)
    this.name = 'RemoteRelayRequiredError'
  }
}

/** The tunnel cannot start or dial: the optional `@number0/iroh` peer is missing, or the endpoint failed. */
export class RemoteTransportError extends RemoteAccessError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('REMOTE_TRANSPORT', message, options)
    this.name = 'RemoteTransportError'
  }
}

/** The state directory holds no usable remote-access state, or it cannot be written. */
export class RemoteStateError extends RemoteAccessError {
  constructor(
    message: string,
    readonly path: string,
    options?: { cause?: unknown },
  ) {
    super('REMOTE_STATE', message, options)
    this.name = 'RemoteStateError'
  }
}

/** The instance refused an enrollment, or it ended before an answer. `reason` is the server's word. */
export class RemoteEnrollmentError extends RemoteAccessError {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super('REMOTE_ENROLLMENT', message)
    this.name = 'RemoteEnrollmentError'
  }
}
