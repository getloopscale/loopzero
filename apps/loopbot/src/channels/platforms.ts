import { join } from 'node:path'

import type { PlatformName } from '@getloopscale/loopzero-gateway'

import { LoopBotConfigError } from '../control-plane/errors.js'

/**
 * For each platform, the setting its adapter reads and the environment variable that supplies it.
 * Every variable is required: a platform runs only when all of its variables are set (FR-003).
 *
 * WhatsApp's `verifyToken` is not an adapter option; the webhook route answers Meta's subscription
 * check with it, so it is required here and collected as a secret like the rest. SMS goes through
 * Twilio only (D6).
 */
const PLATFORM_VARIABLES = {
  telegram: { token: 'LOOPBOT_TELEGRAM_TOKEN' },
  discord: { token: 'LOOPBOT_DISCORD_TOKEN' },
  slack: { botToken: 'LOOPBOT_SLACK_BOT_TOKEN', appToken: 'LOOPBOT_SLACK_APP_TOKEN' },
  matrix: {
    homeserverUrl: 'LOOPBOT_MATRIX_HOMESERVER_URL',
    accessToken: 'LOOPBOT_MATRIX_ACCESS_TOKEN',
    userId: 'LOOPBOT_MATRIX_USER_ID',
  },
  mattermost: { baseUrl: 'LOOPBOT_MATTERMOST_BASE_URL', accessToken: 'LOOPBOT_MATTERMOST_ACCESS_TOKEN' },
  email: {
    address: 'LOOPBOT_EMAIL_ADDRESS',
    password: 'LOOPBOT_EMAIL_PASSWORD',
    imapHost: 'LOOPBOT_EMAIL_IMAP_HOST',
    smtpHost: 'LOOPBOT_EMAIL_SMTP_HOST',
  },
  line: { channelSecret: 'LOOPBOT_LINE_CHANNEL_SECRET', channelAccessToken: 'LOOPBOT_LINE_CHANNEL_ACCESS_TOKEN' },
  whatsapp: {
    accessToken: 'LOOPBOT_WHATSAPP_ACCESS_TOKEN',
    phoneNumberId: 'LOOPBOT_WHATSAPP_PHONE_NUMBER_ID',
    appSecret: 'LOOPBOT_WHATSAPP_APP_SECRET',
    verifyToken: 'LOOPBOT_WHATSAPP_VERIFY_TOKEN',
  },
  teams: {
    clientId: 'LOOPBOT_TEAMS_CLIENT_ID',
    clientSecret: 'LOOPBOT_TEAMS_CLIENT_SECRET',
    tenantId: 'LOOPBOT_TEAMS_TENANT_ID',
  },
  google_chat: {
    serviceAccountFile: 'LOOPBOT_GOOGLE_CHAT_SERVICE_ACCOUNT_FILE',
    audience: 'LOOPBOT_GOOGLE_CHAT_AUDIENCE',
  },
  signal: { account: 'LOOPBOT_SIGNAL_ACCOUNT' },
  imessage: { enabled: 'LOOPBOT_IMESSAGE_ENABLED' },
  raft: { enabled: 'LOOPBOT_RAFT_ENABLED' },
  x: {
    userId: 'LOOPBOT_X_USER_ID',
    username: 'LOOPBOT_X_USERNAME',
    clientId: 'LOOPBOT_X_CLIENT_ID',
    clientSecret: 'LOOPBOT_X_CLIENT_SECRET',
    refreshToken: 'LOOPBOT_X_REFRESH_TOKEN',
    allowFrom: 'LOOPBOT_X_ALLOW_FROM',
  },
  wechat: { appId: 'LOOPBOT_WECHAT_APP_ID', appSecret: 'LOOPBOT_WECHAT_APP_SECRET', token: 'LOOPBOT_WECHAT_TOKEN' },
  wecom: {
    corpId: 'LOOPBOT_WECOM_CORP_ID',
    corpSecret: 'LOOPBOT_WECOM_CORP_SECRET',
    agentId: 'LOOPBOT_WECOM_AGENT_ID',
    token: 'LOOPBOT_WECOM_TOKEN',
    encodingAesKey: 'LOOPBOT_WECOM_ENCODING_AES_KEY',
  },
  yuanbao: {
    appId: 'LOOPBOT_YUANBAO_APP_ID',
    appSecret: 'LOOPBOT_YUANBAO_APP_SECRET',
    callbackSecret: 'LOOPBOT_YUANBAO_CALLBACK_SECRET',
  },
  qq: { appId: 'LOOPBOT_QQ_APP_ID', appSecret: 'LOOPBOT_QQ_APP_SECRET' },
  zalo: {
    appId: 'LOOPBOT_ZALO_APP_ID',
    oaSecretKey: 'LOOPBOT_ZALO_OA_SECRET_KEY',
    accessToken: 'LOOPBOT_ZALO_ACCESS_TOKEN',
  },
  tlon_urbit: {
    shipUrl: 'LOOPBOT_TLON_URBIT_SHIP_URL',
    ship: 'LOOPBOT_TLON_URBIT_SHIP',
    code: 'LOOPBOT_TLON_URBIT_CODE',
  },
  sms: {
    accountSid: 'LOOPBOT_SMS_TWILIO_ACCOUNT_SID',
    authToken: 'LOOPBOT_SMS_TWILIO_AUTH_TOKEN',
    fromNumber: 'LOOPBOT_SMS_TWILIO_FROM_NUMBER',
    publicUrl: 'LOOPBOT_SMS_PUBLIC_URL',
  },
} as const satisfies Partial<Record<PlatformName, Readonly<Record<string, string>>>>

/**
 * The platforms LoopBot can run. `PlatformName` also lists the gateway's other platforms (Signal,
 * IRC, ...), which have no adapter package here, so every map keyed by all platforms is keyed by
 * this instead: adding a platform to the table above is what makes those maps demand a decision.
 */
export type SupportedPlatform = keyof typeof PLATFORM_VARIABLES

type PlatformVariables = typeof PLATFORM_VARIABLES

/** Optional: the signal-cli binary; the adapter looks `signal-cli` up on `PATH` when unset. */
export const SIGNAL_CLI_PATH_VARIABLE = 'LOOPBOT_SIGNAL_CLI_PATH'

/** Optional: the `imsg` binary, or a script running `imsg rpc` on a Mac over ssh; `imsg` on `PATH` when unset. */
export const IMESSAGE_CLI_PATH_VARIABLE = 'LOOPBOT_IMESSAGE_CLI_PATH'
/** Optional: the Messages database `imsg` reads. */
export const IMESSAGE_DB_PATH_VARIABLE = 'LOOPBOT_IMESSAGE_DB_PATH'

/** Optional: the Raft CLI; the adapter looks `raft` up on `PATH` when unset. */
export const RAFT_CLI_PATH_VARIABLE = 'LOOPBOT_RAFT_CLI_PATH'

/** Optional: an app-only bearer token X reads mentions with. */
export const X_BEARER_TOKEN_VARIABLE = 'LOOPBOT_X_BEARER_TOKEN'
/** Optional: a positive integer turns guest mode on, with this many answered mentions per author per UTC day. */
export const X_GUEST_DAILY_LIMIT_VARIABLE = 'LOOPBOT_X_GUEST_DAILY_LIMIT'

/** X: the adapter's options, with the allowlist split into handles or user ids. */
export interface XSettings {
  readonly userId: string
  readonly username: string
  readonly clientId: string
  readonly clientSecret: string
  readonly refreshToken: string
  readonly allowFrom: readonly string[]
  readonly bearerToken?: string
  readonly guest?: { readonly dailyLimit: number }
}

/** The environment variable that picks WhatsApp's backend: `cloud` (the default) or `baileys` (QR-linked WhatsApp Web). */
export const WHATSAPP_BACKEND_VARIABLE = 'LOOPBOT_WHATSAPP_BACKEND'
/** Where the Baileys pairing is kept; defaults to `whatsapp-session` under `LOOPBOT_STATE_DIR`. */
export const WHATSAPP_SESSION_DIR_VARIABLE = 'LOOPBOT_WHATSAPP_SESSION_DIR'

/** WhatsApp through Baileys: no credential, a directory holding the pairing a QR scan made. */
export interface WhatsAppBaileysSettings {
  readonly sessionDir: string
}

type CloudSettings<P extends SupportedPlatform> = { readonly [K in keyof PlatformVariables[P]]: string }

/** The settings one platform's adapter is built from, keyed by the adapter's own option names. */
export type PlatformSettings<P extends SupportedPlatform> = P extends 'whatsapp'
  ? CloudSettings<'whatsapp'> | WhatsAppBaileysSettings
  : P extends 'signal'
    ? CloudSettings<'signal'> & { readonly signalCliPath?: string }
    : P extends 'imessage'
      ? { readonly cliPath?: string; readonly dbPath?: string }
      : P extends 'raft'
        ? { readonly command?: string }
        : P extends 'x'
          ? XSettings
          : CloudSettings<P>

/** The Baileys settings when WhatsApp is set up that way, narrowing the union. */
export function isBaileys(settings: PlatformSettings<'whatsapp'>): settings is WhatsAppBaileysSettings {
  return 'sessionDir' in settings
}

/** The session directory, from the environment; undefined when neither it nor a state directory is set. */
export function whatsappSessionDir(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const explicit = (env[WHATSAPP_SESSION_DIR_VARIABLE] ?? '').trim()
  if (explicit !== '') return explicit
  const state = (env.LOOPBOT_STATE_DIR ?? '').trim()
  return state === '' ? undefined : join(state, 'whatsapp-session')
}

/** Whether `LOOPBOT_WHATSAPP_BACKEND` selects Baileys. Any other non-empty value is refused. */
export function whatsappUsesBaileys(env: Readonly<Record<string, string | undefined>>): boolean {
  const backend = (env[WHATSAPP_BACKEND_VARIABLE] ?? '').trim().toLowerCase()
  if (backend === '' || backend === 'cloud') return false
  if (backend === 'baileys') return true
  throw new LoopBotConfigError(`${WHATSAPP_BACKEND_VARIABLE} must be cloud or baileys, not "${backend}"`, {
    variable: WHATSAPP_BACKEND_VARIABLE,
  })
}

/** A platform whose every variable is set, with the settings read from them. */
export type ConfiguredPlatform = {
  readonly [P in SupportedPlatform]: { readonly platform: P; readonly settings: PlatformSettings<P> }
}[SupportedPlatform]

/** A platform left out, and the variables it lacks. Never carries a value. */
export interface SkippedPlatform {
  readonly platform: SupportedPlatform
  readonly missing: readonly string[]
}

export interface ResolvedPlatforms {
  readonly configured: readonly ConfiguredPlatform[]
  readonly skipped: readonly SkippedPlatform[]
  /** Every value a configured platform read, for the output mask (D9). Never logged. */
  readonly secrets: readonly string[]
}

export interface PlatformSpec {
  readonly platform: SupportedPlatform
  readonly variables: readonly string[]
}

/** The ten platforms of FR-001, in the order the loop starts them. */
export const PLATFORMS: readonly PlatformSpec[] = (Object.keys(PLATFORM_VARIABLES) as SupportedPlatform[]).map(
  (platform) => ({ platform, variables: Object.values(PLATFORM_VARIABLES[platform]) }),
)

/**
 * Split the environment into the platforms that can run and the ones skipped. A variable that is
 * unset, empty or only whitespace counts as missing (`export X=` in a shell yields `""`); a value
 * is passed on trimmed, so a trailing newline from an environment file never reaches an adapter.
 */
export function resolvePlatforms(
  env: Readonly<Record<string, string | undefined>>,
  os: string = process.platform,
): ResolvedPlatforms {
  const configured: ConfiguredPlatform[] = []
  const skipped: SkippedPlatform[] = []
  const secrets: string[] = []
  for (const { platform } of PLATFORMS) {
    if (platform === 'whatsapp' && whatsappUsesBaileys(env)) {
      const sessionDir = whatsappSessionDir(env)
      if (sessionDir === undefined) skipped.push({ platform, missing: [WHATSAPP_SESSION_DIR_VARIABLE, 'LOOPBOT_STATE_DIR'] })
      else configured.push({ platform, settings: { sessionDir } })
      continue
    }
    const read = Object.entries(PLATFORM_VARIABLES[platform]).map(
      ([setting, variable]) => [setting, variable, (env[variable] ?? '').trim()] as const,
    )
    const missing = read.filter(([, , value]) => value === '').map(([, variable]) => variable)
    if (missing.length > 0) {
      skipped.push({ platform, missing })
      continue
    }
    if (platform === 'imessage') {
      // iMessage needs Messages signed in on a Mac; refuse it elsewhere rather than loop on a missing `imsg`.
      if (os !== 'darwin') {
        throw new LoopBotConfigError(
          `iMessage runs only on macOS with Messages signed in (this is ${os}); unset LOOPBOT_IMESSAGE_ENABLED`,
          { variable: 'LOOPBOT_IMESSAGE_ENABLED' },
        )
      }
      const cliPath = (env[IMESSAGE_CLI_PATH_VARIABLE] ?? '').trim()
      const dbPath = (env[IMESSAGE_DB_PATH_VARIABLE] ?? '').trim()
      configured.push({
        platform,
        settings: { ...(cliPath === '' ? {} : { cliPath }), ...(dbPath === '' ? {} : { dbPath }) },
      })
      continue // the enabling flag is no secret; masking it would blank every "1" in the output
    }
    if (platform === 'raft') {
      // The Raft CLI holds its own login: no secret, and the enabling flag must not be masked.
      const command = (env[RAFT_CLI_PATH_VARIABLE] ?? '').trim()
      configured.push({ platform, settings: command === '' ? {} : { command } })
      continue
    }
    if (platform === 'x') {
      const x = xSettings(env, read)
      if (x === undefined) {
        skipped.push({ platform, missing: [PLATFORM_VARIABLES.x.allowFrom] })
        continue
      }
      configured.push({ platform, settings: x })
      secrets.push(x.clientSecret, x.refreshToken, ...(x.bearerToken === undefined ? [] : [x.bearerToken]))
      continue
    }
    // Safe: `settings` has exactly the keys of this platform's row, which `PlatformSettings<P>`
    // is derived from; TypeScript cannot pair a loop variable of a union with its own row.
    const settings = Object.fromEntries(read.map(([setting, , value]) => [setting, value]))
    const signalCliPath = (env[SIGNAL_CLI_PATH_VARIABLE] ?? '').trim()
    if (platform === 'signal' && signalCliPath !== '') settings.signalCliPath = signalCliPath
    configured.push({ platform, settings } as ConfiguredPlatform)
    secrets.push(...read.map(([, , value]) => value))
  }
  return { configured, skipped, secrets }
}

/** X's settings from the environment; undefined when the allowlist has no entry, since the adapter would answer nobody. */
function xSettings(
  env: Readonly<Record<string, string | undefined>>,
  read: readonly (readonly [string, string, string])[],
): XSettings | undefined {
  const value = (name: string): string => read.find(([setting]) => setting === name)?.[2] ?? ''
  const allowFrom = value('allowFrom')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  if (allowFrom.length === 0) return undefined
  const bearerToken = (env[X_BEARER_TOKEN_VARIABLE] ?? '').trim()
  const limit = (env[X_GUEST_DAILY_LIMIT_VARIABLE] ?? '').trim()
  if (limit !== '' && !/^[1-9]\d*$/.test(limit)) {
    throw new LoopBotConfigError(`${X_GUEST_DAILY_LIMIT_VARIABLE} must be a positive integer`, {
      variable: X_GUEST_DAILY_LIMIT_VARIABLE,
    })
  }
  return {
    userId: value('userId'),
    username: value('username'),
    clientId: value('clientId'),
    clientSecret: value('clientSecret'),
    refreshToken: value('refreshToken'),
    allowFrom,
    ...(bearerToken === '' ? {} : { bearerToken }),
    ...(limit === '' ? {} : { guest: { dailyLimit: Number(limit) } }),
  }
}
