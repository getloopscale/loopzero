import { HostError } from '../host-error.js'

/** Why `loopzero-host/channel-access` refused something. Stable and machine-readable. */
export type ChannelAccessErrorCode =
  /** The owners variable names nobody. */
  | 'missing_owner'
  /** A variable holds a value outside the accepted ones. */
  | 'invalid_choice'
  /** The `pairing` DM policy has no state directory to keep pairings in. */
  | 'missing_state_dir'
  /** An entry is not `platform:id`, or has no id. */
  | 'invalid_address'
  /** An entry names a platform no descriptor declares. */
  | 'unknown_platform'
  /** An entry names a platform whose sender id nothing authenticates. */
  | 'unauthenticated_sender'
  /** A group has no name, too few members, or a member with a malformed account. */
  | 'invalid_group'
  /** Two groups share a name, or a channel is in two broadcast groups. */
  | 'duplicate_group'
  /** An allowlist entry names an access group nobody defined. */
  | 'undefined_access_group'
  /** A runtime allowlist entry names an access group, which only the environment may do. */
  | 'access_group_entry'
  /** A broadcast group names a channel that is not configured. */
  | 'unconfigured_channel'
  /** Two descriptors of one platform disagree on whether its sender is authenticated. */
  | 'conflicting_sender_identity'
  /** A refusal text was given for a platform whose descriptor declares its sender authenticated. */
  | 'reason_for_authenticated_platform'

/**
 * A refused access setting or entry. The message names the variable and the platform and never
 * quotes an id, which can identify a person.
 */
export class ChannelAccessError extends HostError {
  declare readonly code: ChannelAccessErrorCode
  /** The environment variable the refusal is about; absent for a runtime entry or a descriptor set. */
  readonly variable: string | undefined

  constructor(code: ChannelAccessErrorCode, message: string, variable?: string) {
    super(code, message)
    this.name = 'ChannelAccessError'
    this.variable = variable
  }
}
