import { BrowserAccessError } from './errors.js'
import type { MiniAppLaunchTickets } from './launch-tickets.js'
import { positiveInteger } from './secrets.js'
import type { BrowserSession, BrowserSessionStore } from './session-store.js'
import {
  assertTelegramBotToken,
  type TelegramInitDataRefusal,
  type TelegramWebAppUser,
  verifyTelegramInitData,
} from './telegram-init-data.js'

const HOUR_MS = 3_600_000

export interface TelegramMiniAppSignInOptions {
  /** The token of the bot the Mini App is opened from. Never leaves the server. */
  readonly botToken: string
  /** Whether the Telegram user `userId` (decimal) may hold a session. Everyone else is refused. */
  readonly isOwner: (userId: string) => boolean
  readonly sessions: BrowserSessionStore
  /** The oldest `auth_date` accepted, in seconds. Default: 300. */
  readonly maxAgeSeconds?: number
  /** How long a Mini App session lasts. Default: 12 hours. */
  readonly sessionTtlMs?: number
  /**
   * The tickets a bot command puts in a launch button's URL. A sign-in that carries a ticket is
   * accepted only when this store spends it for the same user; one without a ticket (the menu
   * button) is unaffected. Without a store, any ticket is refused as `launch_ticket_unknown`.
   */
  readonly launchTickets?: MiniAppLaunchTickets
  readonly now?: () => number
}

export type MiniAppSignInResult =
  | {
      readonly ok: true
      readonly session: BrowserSession
      readonly credential: string
      readonly user: TelegramWebAppUser
    }
  | {
      readonly ok: false
      readonly reason:
        | TelegramInitDataRefusal
        | 'replayed'
        | 'not_owner'
        | 'launch_ticket_unknown'
        | 'launch_ticket_expired'
        | 'launch_ticket_wrong_user'
      /** For `not_owner`: the numeric id to add to the owner list. Only ever from signed data. */
      readonly userId?: string
    }

export interface TelegramMiniAppSignIn {
  /**
   * Exchange the Mini App's `initData` for a browser session, once per signed payload. With
   * `launchTicket`, the ticket must also be spent for the signed user; it is checked only after the
   * `initData` verifies, so a forged request never spends someone's ticket.
   */
  signIn(initData: string, launchTicket?: string): Promise<MiniAppSignInResult>
}

/**
 * Telegram Mini App sign-in: `initData` checked with `verifyTelegramInitData`, each signed payload
 * accepted once (a second use within its lifetime is `replayed`), a launch ticket spent when one is
 * presented, the user mapped to an owner by `isOwner`, and a `telegram` session issued in the same
 * store paired browsers use, with the same reach.
 */
export function createTelegramMiniAppSignIn(
  options: TelegramMiniAppSignInOptions,
): TelegramMiniAppSignIn {
  assertTelegramBotToken(options.botToken)
  const now = options.now ?? Date.now
  const maxAgeSeconds = positiveInteger('maxAgeSeconds', options.maxAgeSeconds, 300)
  const sessionTtlMs = positiveInteger('sessionTtlMs', options.sessionTtlMs, 12 * HOUR_MS)
  // hash -> when it can no longer verify anyway; past that the entry is useless and dropped.
  const used = new Map<string, number>()
  return {
    async signIn(initData, launchTicket) {
      const check = verifyTelegramInitData(initData, options.botToken, { maxAgeSeconds, now })
      if (!check.ok) return { ok: false, reason: check.reason }
      const { data } = check
      for (const [hash, until] of used) if (until <= now()) used.delete(hash)
      if (used.has(data.hash)) return { ok: false, reason: 'replayed' }
      used.set(data.hash, (data.authDate + maxAgeSeconds) * 1000 + 60_000)
      if (launchTicket !== undefined) {
        const spent = options.launchTickets?.consume(launchTicket, data.user.id) ?? 'unknown'
        if (spent !== 'ok') return { ok: false, reason: `launch_ticket_${spent}` }
      }
      if (!options.isOwner(data.user.id))
        return { ok: false, reason: 'not_owner', userId: data.user.id }
      const name = [data.user.firstName, data.user.lastName].filter(Boolean).join(' ')
      const who = data.user.username === undefined ? name : '@' + data.user.username
      const label = `Telegram ${who} (${data.user.id})`
      const { session, credential } = await options.sessions.issue({
        kind: 'telegram',
        label,
        subject: data.user.id,
        ttlMs: sessionTtlMs,
      })
      return { ok: true, session, credential, user: data.user }
    },
  }
}

export interface TelegramMenuButtonOptions {
  readonly botToken: string
  /** The Mini App's URL. Telegram's `WebAppInfo` requires HTTPS. */
  readonly url: string
  /** The button's text. Default: `Open panel`. */
  readonly text?: string
  /** The private chat (the user id) to set it in; without it, the bot's default for every chat. */
  readonly chatId?: string
  readonly fetch?: typeof fetch
  /** Default: `https://api.telegram.org`. */
  readonly apiBase?: string
}

/** Refuse a Mini App URL Telegram would refuse: it must be absolute and HTTPS. */
export function assertMiniAppUrl(url: string): URL {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error) {
    throw new BrowserAccessError('invalid_option', 'the Mini App URL is not an absolute URL', {
      cause: error,
    })
  }
  if (parsed.protocol !== 'https:') {
    throw new BrowserAccessError(
      'invalid_option',
      `the Mini App URL must be https: (Telegram's WebAppInfo requires it), not ${parsed.protocol}`,
    )
  }
  return parsed
}

/**
 * Set the bot's menu button to open the Mini App, with the Bot API's `setChatMenuButton` and a
 * `MenuButtonWebApp`. A refusal throws `BrowserAccessError` `telegram_api_failed` with Telegram's
 * description; neither the token nor the request URL is ever in the message.
 */
export async function setTelegramMenuButton(options: TelegramMenuButtonOptions): Promise<void> {
  assertTelegramBotToken(options.botToken)
  const url = assertMiniAppUrl(options.url).toString()
  const send = options.fetch ?? fetch
  const base = options.apiBase ?? 'https://api.telegram.org'
  const body = {
    ...(options.chatId === undefined ? {} : { chat_id: Number(options.chatId) }),
    menu_button: { type: 'web_app', text: options.text ?? 'Open panel', web_app: { url } },
  }
  let response: Response
  try {
    response = await send(`${base}/bot${options.botToken}/setChatMenuButton`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    // The cause is left off: a network error's message can carry the URL, and the URL the token.
    throw new BrowserAccessError(
      'telegram_api_failed',
      `setChatMenuButton could not reach the Bot API (${error instanceof Error ? error.name : 'unknown error'})`,
    )
  }
  let answer: { ok?: unknown; description?: unknown } = {}
  try {
    answer = (await response.json()) as typeof answer
  } catch {
    // A body that is not JSON is reported by its status below.
  }
  if (!response.ok || answer.ok !== true) {
    const description = typeof answer.description === 'string' ? `: ${answer.description}` : ''
    throw new BrowserAccessError(
      'telegram_api_failed',
      `setChatMenuButton answered ${response.status}${description}`,
    )
  }
}
