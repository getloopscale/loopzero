import { HostError } from '../host-error.js'

/** Why `loopzero-host/reply-output` refused something. Stable and machine-readable. */
export type ReplyOutputErrorCode =
  | 'invalid_display_setting'
  | 'invalid_conversation_mode'
  | 'reply_not_delivered'

/** A refusal of `loopzero-host/reply-output`. The message names what was refused, never a value read. */
export class ReplyOutputError extends HostError {
  declare readonly code: ReplyOutputErrorCode

  constructor(code: ReplyOutputErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'ReplyOutputError'
  }
}

/**
 * A display override read from the environment holds a value the setting does not take.
 * `variable` names the environment variable; the value itself is never in the message.
 */
export class DisplayConfigError extends ReplyOutputError {
  declare readonly code: 'invalid_display_setting'
  readonly variable: string

  constructor(variable: string) {
    super('invalid_display_setting', `${variable}: unsupported value`)
    this.name = 'DisplayConfigError'
    this.variable = variable
  }
}

/**
 * A reply the platform refused (`SendResult.ok === false`). Carries the platform and the send
 * error code it answered with, never the message text. When the turn it answered had already
 * failed, `cause` is that turn's error.
 */
export class ReplyDeliveryError extends ReplyOutputError {
  declare readonly code: 'reply_not_delivered'
  readonly platform: string
  /** The `SendResult.error.code` the platform answered with, or `unknown` when it gave none. */
  readonly sendErrorCode: string

  constructor(platform: string, sendErrorCode: string, options?: { cause?: unknown }) {
    super('reply_not_delivered', `${platform}: reply was not delivered (${sendErrorCode})`, options)
    this.name = 'ReplyDeliveryError'
    this.platform = platform
    this.sendErrorCode = sendErrorCode
  }
}
