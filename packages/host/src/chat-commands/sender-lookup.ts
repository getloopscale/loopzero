import type { SenderNames } from './sender-names.js'

/**
 * Ask a chat platform the name a user goes by: the name, `undefined` when the platform knows no
 * such user, and a rejection when the platform could not be asked (a network error, a rate limit,
 * a token without the scope).
 */
export type PlatformUserLookup = (senderId: string) => Promise<string | undefined>

/** A name longer than this is cut, so a hostile profile name cannot bloat a listing. */
const MAX_NAME_LENGTH = 64

const clean = (name: string | null | undefined): string | undefined => {
  const trimmed = name?.replace(/\s+/g, ' ').trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed.slice(0, MAX_NAME_LENGTH)
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const fn = (value: unknown, key: string): ((...args: never[]) => unknown) | undefined => {
  if (!isObject(value)) return undefined
  const member = value[key]
  return typeof member === 'function' ? (member as (...args: never[]) => unknown) : undefined
}

/** The part of Slack's `users.info` answer a name is read from. */
interface SlackUser {
  readonly name?: string
  readonly real_name?: string
  readonly profile?: { readonly display_name?: string; readonly real_name?: string }
}

/**
 * Slack, through the Bolt app `SlackAdapter.getApp()` exposes: `users.info` (scope `users:read`).
 * The name is the display name, else the real name, else the handle, as OpenClaw's
 * `resolveSlackUserAllowlist` picks it.
 */
function slackLookup(adapter: unknown): PlatformUserLookup | undefined {
  const getApp = fn(adapter, 'getApp')
  const app = getApp?.call(adapter) as { client?: { users?: { info?: unknown } } } | undefined
  const users = app?.client?.users
  if (fn(users, 'info') === undefined) return undefined
  const info = (users as { info: (args: { user: string }) => Promise<{ user?: SlackUser }> }).info
  return async (senderId) => {
    try {
      const { user } = await info.call(users, { user: senderId })
      return (
        clean(user?.profile?.display_name) ??
        clean(user?.profile?.real_name) ??
        clean(user?.real_name) ??
        clean(user?.name)
      )
    } catch (error) {
      if ((error as { data?: { error?: string } }).data?.error === 'user_not_found')
        return undefined
      throw error
    }
  }
}

/**
 * Discord, through the discord.js client `DiscordAdapter.getBot()` exposes: `users.fetch`. The
 * name is the global display name, else the username, as OpenClaw's `resolveDiscordUserAllowlist`.
 */
function discordLookup(adapter: unknown): PlatformUserLookup | undefined {
  const getBot = fn(adapter, 'getBot')
  const users = (getBot?.call(adapter) as { users?: unknown } | undefined)?.users
  if (fn(users, 'fetch') === undefined) return undefined
  const fetchUser = (
    users as { fetch: (id: string) => Promise<{ globalName?: string | null; username?: string }> }
  ).fetch
  return async (senderId) => {
    try {
      const user = await fetchUser.call(users, senderId)
      return clean(user.globalName) ?? clean(user.username)
    } catch (error) {
      // 10013 is Discord's "Unknown User".
      if ((error as { code?: unknown }).code === 10013) return undefined
      throw error
    }
  }
}

/**
 * Telegram, through the grammY bot `TelegramAdapter.getBot()` exposes: `getChat` on the user's id,
 * which answers for a user who has talked to the bot. The name is first and last name, else
 * `@username`. OpenClaw resolves no Telegram name; the platform has the call, so it is asked.
 */
function telegramLookup(adapter: unknown): PlatformUserLookup | undefined {
  const getBot = fn(adapter, 'getBot')
  const api = (getBot?.call(adapter) as { api?: unknown } | undefined)?.api
  if (fn(api, 'getChat') === undefined) return undefined
  const getChat = (
    api as {
      getChat: (
        id: string,
      ) => Promise<{ first_name?: string; last_name?: string; username?: string }>
    }
  ).getChat
  return async (senderId) => {
    try {
      const chat = await getChat.call(api, senderId)
      const full = clean(
        [chat.first_name, chat.last_name]
          .filter((part) => part !== undefined && part !== '')
          .join(' '),
      )
      return (
        full ?? (clean(chat.username) === undefined ? undefined : `@${clean(chat.username) ?? ''}`)
      )
    } catch (error) {
      // 400 "chat not found": the user never talked to the bot.
      if ((error as { error_code?: unknown }).error_code === 400) return undefined
      throw error
    }
  }
}

const LOOKUPS: ReadonlyMap<string, (adapter: unknown) => PlatformUserLookup | undefined> = new Map([
  ['slack', slackLookup],
  ['discord', discordLookup],
  ['telegram', telegramLookup],
])

/**
 * The user lookup the started adapter of `platform` offers through its published escape hatch
 * (Slack `getApp()`, Discord and Telegram `getBot()`), or `undefined` where it offers none (every
 * other platform, and an adapter that is not connected yet).
 */
export function platformUserLookupOf(
  platform: string,
  adapter: unknown,
): PlatformUserLookup | undefined {
  return LOOKUPS.get(platform)?.(adapter)
}

export interface ResolveSenderNamesOptions {
  readonly platform: string
  readonly senderIds: readonly string[]
  /** The platform's lookup (`platformUserLookupOf`); absent, only `seen` names the senders. */
  readonly lookup?: PlatformUserLookup
  /** The names senders wrote with since the start: the fallback. */
  readonly seen?: Pick<SenderNames, 'nameOf'>
  /** The most senders asked of the platform in one call; the rest get their seen names. Default 50. */
  readonly maxLookups?: number
}

/** The names of some senders, and where they came from. */
export interface ResolvedSenderNames {
  /** `platform` when the platform was asked; `seen` when it has no lookup and only seen names show. */
  readonly source: 'platform' | 'seen'
  /** The name of each sender that has one; a sender with none is left out. */
  readonly names: ReadonlyMap<string, string>
  /** Lookups that failed; their senders show the seen name, if any. */
  readonly failed: number
}

const DEFAULT_MAX_LOOKUPS = 50

/**
 * The names of `senderIds` on `platform`, for `/allowlist --resolve`: asked of the platform, one at
 * a time, where it has a lookup, as OpenClaw's `resolveNames` asks Slack and Discord; else the
 * names seen since the start. A sender the platform does not know, or whose lookup failed, keeps
 * the seen name when there is one. Never rejects.
 */
export async function resolveSenderNames(
  options: ResolveSenderNamesOptions,
): Promise<ResolvedSenderNames> {
  const seenName = (id: string): string | undefined => options.seen?.nameOf(options.platform, id)
  const names = new Map<string, string>()
  let failed = 0
  const maxLookups = options.maxLookups ?? DEFAULT_MAX_LOOKUPS
  for (const [index, id] of options.senderIds.entries()) {
    let name: string | undefined
    if (options.lookup !== undefined && index < maxLookups) {
      try {
        name = await options.lookup(id)
      } catch {
        // Counted and reported by the caller; the seen name stands in.
        failed += 1
      }
    }
    name ??= seenName(id)
    if (name !== undefined) names.set(id, name)
  }
  return { source: options.lookup === undefined ? 'seen' : 'platform', names, failed }
}
