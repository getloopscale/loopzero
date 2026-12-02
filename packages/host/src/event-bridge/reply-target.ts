import { EventBridgeError } from './errors.js'

/** Where an event run's answer is posted: a platform, optionally one labelled account of it, and a chat. */
export interface ReplyTarget {
  readonly platform: string
  /** The labelled account that owns the chat; absent, the platform's default account. */
  readonly account?: string
  readonly channelId: string
}

export interface ReplyTargetOptions {
  /**
   * The channels the app runs, as `channelKey`s from `loopzero-host/channel-accounts`
   * (`telegram`, `telegram@alerts`). A target must name one of them.
   */
  readonly configured: readonly string[]
  /** Whether the target may name an account (`telegram@alerts:42`). Default `true`. */
  readonly accounts?: boolean
}

/**
 * Reads `<platform>[@<account>]:<channel id>`, split at the first `:`, the channel id trimmed.
 * Checks, in this order, and throws an `EventBridgeError` for the first that fails: an account
 * when `accounts` is `false` (`reply_target_takes_no_account`), a `<platform>[@<account>]` that is
 * not in `configured` (`reply_target_not_configured`), an empty channel id
 * (`reply_target_without_channel`). The channel id is never put in an error.
 */
export function parseReplyTarget(text: string, options: ReplyTargetOptions): ReplyTarget {
  const separator = text.indexOf(':')
  const key = separator < 0 ? text : text.slice(0, separator)
  const channelId = separator < 0 ? '' : text.slice(separator + 1).trim()
  if (options.accounts === false && key.includes('@')) {
    throw new EventBridgeError(
      'reply_target_takes_no_account',
      `reply target ${key} names an account, which this target does not take`,
      key,
    )
  }
  if (!options.configured.includes(key)) {
    throw new EventBridgeError(
      'reply_target_not_configured',
      `reply target ${key} is not a configured channel`,
      key,
    )
  }
  if (channelId === '') {
    throw new EventBridgeError(
      'reply_target_without_channel',
      `reply target ${key} names no channel id`,
      key,
    )
  }
  const at = key.indexOf('@')
  return at < 0
    ? { platform: key, channelId }
    : { platform: key.slice(0, at), account: key.slice(at + 1), channelId }
}
