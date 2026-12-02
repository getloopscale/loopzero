import { HostError } from '../host-error.js'

/** Why `loopzero-host/channel-accounts` refused something. Stable and machine-readable. */
export type ChannelAccountsErrorCode =
  | 'invalid_account_label'
  | 'reserved_account_label'
  | 'invalid_route'
  | 'unknown_agent'
  | 'duplicate_account'
  | 'incomplete_account'
  | 'single_account'

/** A refused account label, account route or account channel. The message names what was refused, never a value read. */
export class ChannelAccountsError extends HostError {
  declare readonly code: ChannelAccountsErrorCode
  /** The environment variable or route entry the refusal is about, when there is one. */
  readonly subject: string | undefined

  constructor(code: ChannelAccountsErrorCode, message: string, subject?: string) {
    super(code, message)
    this.name = 'ChannelAccountsError'
    this.subject = subject
  }
}
