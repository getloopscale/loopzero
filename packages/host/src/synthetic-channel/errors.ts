import { HostError } from '../host-error.js'

/** Why `loopzero-host/synthetic-channel` refused something. Stable and machine-readable. */
export type SyntheticChannelErrorCode = 'invalid_inbound' | 'invalid_option'

/** A synthetic-channel refusal: an inbound message or an option the channel cannot take. */
export class SyntheticChannelError extends HostError {
  declare readonly code: SyntheticChannelErrorCode

  constructor(code: SyntheticChannelErrorCode, message: string) {
    super(code, message)
    this.name = 'SyntheticChannelError'
  }
}
