import { BrowserAccessError } from './errors.js'
import { digestOf, positiveInteger, randomSecret } from './secrets.js'
import { assertMiniAppUrl } from './telegram-mini-app.js'

const FIVE_MINUTES_MS = 300_000
const NUMERIC_USER_ID = /^\d+$/

/** What a launch ticket check answered. */
export type LaunchTicketCheck = 'ok' | 'unknown' | 'expired' | 'wrong_user'

/** A ticket just issued: the value for the button's URL, and when it stops being accepted. */
export interface IssuedLaunchTicket {
  readonly ticket: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/**
 * One-use tickets that bind a Mini App launch to the Telegram user it was offered to. A bot command
 * issues one for the sender and puts it in the button's URL; the sign-in consumes it with the user
 * id from the signed `initData`, so a link that leaks to someone else, or is opened twice, signs no
 * one in.
 */
export interface MiniAppLaunchTickets {
  /** A new ticket for `userId` (decimal digits). Throws `invalid_option` for any other id. */
  issue(userId: string): IssuedLaunchTicket
  /**
   * Spend `ticket` for `userId`: `ok` once, then `unknown`. A ticket past its lifetime is `expired`;
   * one presented by another user is `wrong_user` and is spent all the same.
   */
  consume(ticket: string, userId: string): LaunchTicketCheck
}

export interface MiniAppLaunchTicketsOptions {
  /** How long a ticket is accepted, in milliseconds. Default: five minutes. */
  readonly ttlMs?: number
  /** The most tickets held at once; issuing past it drops the oldest. Default: 1000. */
  readonly maxOutstanding?: number
  /** Epoch milliseconds. */
  readonly now?: () => number
}

/**
 * Launch tickets in memory: 32 random bytes each, kept only as their SHA-256 so the table never
 * holds a usable ticket. A restart forgets them, which costs a person one more tap of the command.
 */
export function createMiniAppLaunchTickets(
  options: MiniAppLaunchTicketsOptions = {},
): MiniAppLaunchTickets {
  const ttlMs = positiveInteger('ttlMs', options.ttlMs, FIVE_MINUTES_MS)
  const maxOutstanding = positiveInteger('maxOutstanding', options.maxOutstanding, 1000)
  const now = options.now ?? Date.now
  // digest -> who it was issued to and until when; a Map keeps issue order for the oldest-first drop.
  const held = new Map<string, { readonly userId: string; readonly expiresAt: number }>()
  const keyOf = (ticket: string): string => digestOf(ticket).toString('base64url')
  const prune = (): void => {
    for (const [key, entry] of held) if (entry.expiresAt <= now()) held.delete(key)
  }
  return {
    issue(userId) {
      if (typeof userId !== 'string' || !NUMERIC_USER_ID.test(userId)) {
        throw new BrowserAccessError(
          'invalid_option',
          'a launch ticket is bound to a numeric Telegram user id',
        )
      }
      prune()
      while (held.size >= maxOutstanding) {
        const oldest = held.keys().next().value
        if (oldest === undefined) break
        held.delete(oldest)
      }
      const ticket = randomSecret(32)
      const expiresAt = now() + ttlMs
      held.set(keyOf(ticket), { userId, expiresAt })
      return { ticket, expiresAt }
    },
    consume(ticket, userId) {
      if (typeof ticket !== 'string' || ticket === '') return 'unknown'
      const key = keyOf(ticket)
      const entry = held.get(key)
      if (entry === undefined) return 'unknown'
      held.delete(key)
      if (entry.expiresAt <= now()) return 'expired'
      return entry.userId === userId ? 'ok' : 'wrong_user'
    },
  }
}

/**
 * The Mini App URL a button opens for one launch: `url` with `launchTicket=<ticket>` as its
 * fragment. A fragment never leaves the browser in a request, so the ticket reaches only the page,
 * whose boot script sends it to the sign-in. `url` must be HTTPS, as Telegram requires.
 */
export function miniAppLaunchUrl(url: string, ticket: string): string {
  const parsed = assertMiniAppUrl(url)
  parsed.hash = new URLSearchParams({ launchTicket: ticket }).toString()
  return parsed.toString()
}
