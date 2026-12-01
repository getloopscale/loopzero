import { createHmac, timingSafeEqual } from 'node:crypto'

import { BrowserAccessError } from './errors.js'
import { compareCodeUnits } from './secrets.js'

/** The Telegram user a Mini App was opened by, as `initData` carries it. */
export interface TelegramWebAppUser {
  /** The numeric user id, as a decimal string (it can exceed 32 bits). */
  readonly id: string
  readonly firstName?: string
  readonly lastName?: string
  readonly username?: string
}

/** `initData` that passed the check: the user, when it was signed, and every field as received. */
export interface VerifiedTelegramInitData {
  readonly user: TelegramWebAppUser
  /** Unix seconds: when the Mini App received the data. */
  readonly authDate: number
  /** The `hash` field: unique per signed payload, so a server can refuse a second use. */
  readonly hash: string
  readonly fields: ReadonlyMap<string, string>
}

export type TelegramInitDataRefusal =
  | 'malformed'
  | 'missing_hash'
  | 'bad_hash'
  | 'stale'
  | 'from_the_future'
  | 'missing_user'

export type TelegramInitDataCheck =
  | { readonly ok: true; readonly data: VerifiedTelegramInitData }
  | { readonly ok: false; readonly reason: TelegramInitDataRefusal }

export interface VerifyTelegramInitDataOptions {
  /** The oldest `auth_date` accepted, in seconds. Default: 300. */
  readonly maxAgeSeconds?: number
  /** How far in the future `auth_date` may be, for clock skew, in seconds. Default: 60. */
  readonly clockSkewSeconds?: number
  /** Epoch milliseconds. */
  readonly now?: () => number
}

/** Bot tokens look like `123456:ABC-xyz`; anything else is a configuration mistake. */
const BOT_TOKEN = /^\d+:[A-Za-z0-9_-]{20,}$/
const HASH = /^[0-9a-f]{64}$/
const MAX_INIT_DATA_LENGTH = 8192

/** Refuse a value that cannot be a bot token, without quoting it. */
export function assertTelegramBotToken(botToken: string): void {
  if (typeof botToken !== 'string' || !BOT_TOKEN.test(botToken)) {
    throw new BrowserAccessError(
      'invalid_option',
      'botToken is not a Telegram bot token (<digits>:<secret>)',
    )
  }
}

/**
 * The secret key of the check: HMAC-SHA-256 of the bot token with the constant `WebAppData` as the
 * key, as Telegram's "Validating data received via the Mini App" specifies.
 */
function secretKeyOf(botToken: string): Buffer {
  // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- Telegram's published constant, not a secret
  return createHmac('sha256', 'WebAppData').update(botToken).digest()
}

function parseUser(raw: string | undefined): TelegramWebAppUser | undefined {
  if (raw === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const { id, first_name, last_name, username } = parsed as Record<string, unknown>
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' ? value : undefined
  const firstName = text(first_name)
  const lastName = text(last_name)
  const name = text(username)
  return {
    id: String(id),
    ...(firstName === undefined ? {} : { firstName }),
    ...(lastName === undefined ? {} : { lastName }),
    ...(name === undefined ? {} : { username: name }),
  }
}

/**
 * Check Telegram WebApp `initData` the way Telegram's "Validating data received via the Mini App"
 * (core.telegram.org/bots/webapps) specifies: the data-check-string is every received field except
 * `hash`, sorted by key, as `key=<value>` joined by a line feed; the secret key is
 * HMAC-SHA-256(key "WebAppData", bot token); the data is Telegram's when the hex HMAC-SHA-256 of the
 * data-check-string under that key equals `hash`. The comparison is constant time, and `auth_date`
 * must be no older than `maxAgeSeconds`. Expected refusals are returned, never thrown; a value that
 * cannot be a bot token throws `BrowserAccessError` `invalid_option`.
 */
export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  options: VerifyTelegramInitDataOptions = {},
): TelegramInitDataCheck {
  assertTelegramBotToken(botToken)
  const maxAgeSeconds = options.maxAgeSeconds ?? 300
  const skewSeconds = options.clockSkewSeconds ?? 60
  const now = options.now ?? Date.now
  if (typeof initData !== 'string' || initData === '' || initData.length > MAX_INIT_DATA_LENGTH)
    return { ok: false, reason: 'malformed' }
  const fields = new Map<string, string>()
  for (const [key, value] of new URLSearchParams(initData)) {
    // A repeated key has no single value to sign; Telegram never sends one.
    if (fields.has(key)) return { ok: false, reason: 'malformed' }
    fields.set(key, value)
  }
  const hash = fields.get('hash')
  if (hash === undefined) return { ok: false, reason: 'missing_hash' }
  if (!HASH.test(hash)) return { ok: false, reason: 'bad_hash' }
  const dataCheckString = [...fields.keys()]
    .filter((key) => key !== 'hash')
    .sort(compareCodeUnits)
    .map((key) => `${key}=${fields.get(key) ?? ''}`)
    .join('\n')
  const expected = createHmac('sha256', secretKeyOf(botToken)).update(dataCheckString).digest()
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return { ok: false, reason: 'bad_hash' }
  // Only signed data is read past this point.
  const authDate = Number(fields.get('auth_date'))
  if (!Number.isSafeInteger(authDate) || authDate <= 0) return { ok: false, reason: 'malformed' }
  const ageSeconds = now() / 1000 - authDate
  if (ageSeconds > maxAgeSeconds) return { ok: false, reason: 'stale' }
  if (ageSeconds < -skewSeconds) return { ok: false, reason: 'from_the_future' }
  const user = parseUser(fields.get('user'))
  if (user === undefined) return { ok: false, reason: 'missing_user' }
  return { ok: true, data: { user, authDate, hash, fields } }
}

/**
 * Sign fields as Telegram does, for tests and local tools: the `initData` query string a Mini App
 * opened by that bot would receive. Never ship a bot token to a browser to call this.
 */
export function signTelegramInitData(
  fields: Readonly<Record<string, string>>,
  botToken: string,
): string {
  assertTelegramBotToken(botToken)
  const entries = Object.entries(fields).filter(([key]) => key !== 'hash')
  const dataCheckString = [...entries]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
  const hash = createHmac('sha256', secretKeyOf(botToken)).update(dataCheckString).digest('hex')
  return new URLSearchParams([...entries, ['hash', hash]]).toString()
}
