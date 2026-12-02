import { HostError } from '../host-error.js'

/** Why `loopzero-host/event-bridge` refused something. Stable and machine-readable. */
export type EventBridgeErrorCode =
  | 'reply_target_takes_no_account'
  | 'reply_target_not_configured'
  | 'reply_target_without_channel'

/**
 * A refusal of `loopzero-host/event-bridge`. `target` is the `<platform>[@<account>]` part the
 * refusal is about, a name the owner chose from a fixed list; a channel id is never carried.
 */
export class EventBridgeError extends HostError {
  declare readonly code: EventBridgeErrorCode
  readonly target: string

  constructor(code: EventBridgeErrorCode, message: string, target: string) {
    super(code, message)
    this.name = 'EventBridgeError'
    this.target = target
  }
}
