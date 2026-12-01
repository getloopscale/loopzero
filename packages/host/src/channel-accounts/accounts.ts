import type { BasePlatformAdapter, MessageEvent } from 'loopzero-gateway'

import { ChannelAccountsError } from './errors.js'

/**
 * The account a platform's unlabelled settings sign in as, and the account a route that names
 * none binds. OpenClaw calls it `default` as well.
 */
export const DEFAULT_ACCOUNT = 'default'

/** A route's account that matches every account of its platform (`telegram@*=agent`). */
export const ANY_ACCOUNT = '*'

/** Joins a variable to the account its value belongs to: `TELEGRAM_TOKEN__ALERTS` is account `alerts`. */
export const ACCOUNT_SEPARATOR = '__'

/** The characters of an account id; `isAccountId` also refuses an underscore at either end or doubled. */
const ACCOUNT_CHARACTERS = /^[a-z0-9_]+$/

type Env = Readonly<Record<string, string | undefined>>

/** An inbound event with the account that received it; absent means the default account. */
export type AccountMessageEvent = MessageEvent & { readonly account?: string }

/** Whether `value` is a valid account id (`alerts`, `work_bot`). */
export function isAccountId(value: string): boolean {
  return (
    ACCOUNT_CHARACTERS.test(value) &&
    !value.startsWith('_') &&
    !value.endsWith('_') &&
    !value.includes('__')
  )
}

/** The account that received `event`: the one stamped on it, or the default account. */
export function accountOf(event: MessageEvent): string {
  const { account } = event as AccountMessageEvent
  return account === undefined || account === '' ? DEFAULT_ACCOUNT : account
}

/** `event` as received by `account`. The default account leaves the event as it is. */
export function withAccount<E extends MessageEvent>(event: E, account: string): E {
  return account === DEFAULT_ACCOUNT ? event : { ...event, account }
}

/** The name of one account of one platform: `telegram` for the default account, `telegram@alerts` otherwise. */
export function channelKey(platform: string, account: string = DEFAULT_ACCOUNT): string {
  return account === DEFAULT_ACCOUNT ? platform : `${platform}@${account}`
}

/**
 * `telegram` or `telegram@alerts` read back into its platform and account; the default account
 * (written bare or as `@default`) has no `account`. Throws a `ChannelAccountsError`
 * (`invalid_account_label`) for an empty platform or an account that is no account id.
 */
export function parseChannelKey(text: string): {
  readonly platform: string
  readonly account?: string
} {
  const trimmed = text.trim()
  const at = trimmed.indexOf('@')
  const platform = (at < 0 ? trimmed : trimmed.slice(0, at)).trim()
  const account = at < 0 ? undefined : trimmed.slice(at + 1).trim()
  if (platform === '' || (account !== undefined && !isAccountId(account))) {
    throw new ChannelAccountsError(
      'invalid_account_label',
      `"${trimmed}" must be <platform> or <platform>@<account>, the account a lowercase id`,
      trimmed,
    )
  }
  return account === undefined || account === DEFAULT_ACCOUNT ? { platform } : { platform, account }
}

/**
 * The labelled accounts `env` configures for one platform: every `<variable>__<ACCOUNT>` set to a
 * non-blank value, for any of the platform's `variables`, gives account `<account>` (lowercase).
 * Sorted, each once. A suffix that is no valid account id, or that is `DEFAULT`, throws a
 * `ChannelAccountsError` naming the variable; its value is never read into the message.
 */
export function labelledAccounts(env: Env, variables: readonly string[]): string[] {
  const found = new Set<string>()
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.trim() === '') continue
    for (const variable of variables) {
      const lead = `${variable}${ACCOUNT_SEPARATOR}`
      if (!name.startsWith(lead)) continue
      const suffix = name.slice(lead.length)
      const account = suffix.toLowerCase()
      if (suffix !== suffix.toUpperCase() || !isAccountId(account)) {
        throw new ChannelAccountsError(
          'invalid_account_label',
          `${name}: the account label after "${ACCOUNT_SEPARATOR}" must be uppercase letters and digits, with single underscores between them`,
          name,
        )
      }
      if (account === DEFAULT_ACCOUNT) {
        throw new ChannelAccountsError(
          'reserved_account_label',
          `${name}: "${DEFAULT_ACCOUNT.toUpperCase()}" names the unlabelled settings; set ${variable} instead`,
          name,
        )
      }
      found.add(account)
    }
  }
  return [...found].sort((a, b) => a.localeCompare(b))
}

/**
 * `env` as one account reads it: each of `variables` takes the value of
 * `<variable>__<ACCOUNT>`, unset when that is unset, so no labelled account ever falls back to the
 * default account's credential. Every other variable is left as it is (a state directory, a
 * policy). The default account reads `env` unchanged.
 */
export function accountEnv(env: Env, variables: readonly string[], account: string): Env {
  if (account === DEFAULT_ACCOUNT) return env
  if (!isAccountId(account)) {
    throw new ChannelAccountsError(
      'invalid_account_label',
      `"${account}" is not a valid account id`,
      account,
    )
  }
  const view: Record<string, string | undefined> = { ...env }
  const suffix = `${ACCOUNT_SEPARATOR}${account.toUpperCase()}`
  for (const variable of variables) view[variable] = env[`${variable}${suffix}`]
  return view
}

/**
 * `adapter` with every inbound event stamped with `account` before any hook or handler sees it.
 * Everything else reaches the adapter itself, so a reply sent through the result leaves through
 * that same account. The default account returns `adapter` unchanged.
 */
export function accountAdapter<A extends BasePlatformAdapter>(adapter: A, account: string): A {
  if (account === DEFAULT_ACCOUNT) return adapter
  return new Proxy(adapter, {
    get(target, property) {
      if (property === 'onInbound') {
        return (handler: (event: MessageEvent) => Promise<void>) =>
          target.onInbound((event) => handler(withAccount(event, account)))
      }
      const value: unknown = Reflect.get(target, property, target)
      // Bound to the adapter itself: a method that reads a private field fails on a proxy receiver.
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  })
}
