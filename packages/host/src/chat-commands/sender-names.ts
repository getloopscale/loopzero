import type { GatewayHook, MessageEvent } from 'loopzero-gateway'

import { HostError } from '../host-error.js'

/** A sender directory was given a bound that is not a positive integer. */
export class SenderNamesError extends HostError {
  constructor(message: string) {
    super('invalid_option', message)
    this.name = 'SenderNamesError'
  }
}

/**
 * The names senders went by, learned from the messages they sent: what `/allowlist --resolve`
 * shows beside an entry. A chat platform sends a display name or a username with most messages,
 * so the directory knows the senders who wrote since the start; one who never did has no name
 * here. In memory and bounded: past `maxSenders` it forgets the sender it heard from longest ago.
 */
export interface SenderNames {
  /** Record the name `event`'s sender goes by: the display name, else `@username`; none, nothing. */
  record(event: MessageEvent): void
  /** The last name heard for `senderId` on `platform`, or `undefined`. */
  nameOf(platform: string, senderId: string): string | undefined
  /** How many senders it remembers; never more than `maxSenders`. */
  readonly size: number
}

export interface SenderNamesOptions {
  /** The most senders remembered at once. Default: 10,000. */
  readonly maxSenders?: number
}

const DEFAULT_MAX_SENDERS = 10_000
/** A name longer than this is cut, so a hostile display name cannot bloat a listing. */
const MAX_NAME_LENGTH = 64

const keyOf = (platform: string, senderId: string): string => `${platform}:${senderId}`

/** Open an empty {@link SenderNames}. Throws `SenderNamesError` for a bound that is no positive integer. */
export function createSenderNames(options: SenderNamesOptions = {}): SenderNames {
  const maxSenders = options.maxSenders ?? DEFAULT_MAX_SENDERS
  if (!Number.isSafeInteger(maxSenders) || maxSenders <= 0) {
    throw new SenderNamesError('maxSenders must be a positive integer')
  }
  // Insertion order is the order senders were last heard, which is what eviction reads.
  const names = new Map<string, string>()
  return {
    record(event) {
      const display = event.sender.displayName?.trim()
      const username = event.sender.username?.trim()
      const handle =
        username !== undefined && username !== '' ? `@${username.replace(/^@/, '')}` : undefined
      const name = display !== undefined && display !== '' ? display : handle
      if (name === undefined) return
      const key = keyOf(event.platform, event.sender.id)
      names.delete(key)
      names.set(key, name.replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH))
      if (names.size > maxSenders) {
        const oldest = names.keys().next()
        if (oldest.done !== true) names.delete(oldest.value)
      }
    },
    nameOf: (platform, senderId) => names.get(keyOf(platform, senderId)),
    get size() {
      return names.size
    },
  }
}

/**
 * A `pre_inbound` hook that records every inbound sender's name in `names` and lets the message
 * go on. Run it before the access hook, so a stranger's name is known too when an owner allows them.
 */
export function senderNamesHook(names: SenderNames): GatewayHook {
  return {
    name: 'sender-names',
    pre_inbound: (context) => {
      names.record(context.event)
    },
  }
}
