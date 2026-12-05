import { join } from 'node:path'

import type { ChannelDescriptor, PlatformName } from 'loopzero-gateway'
import { buzzChannel } from 'loopzero-gateway-buzz'
import { clickclackChannel } from 'loopzero-gateway-clickclack'
import { discordChannel } from 'loopzero-gateway-discord'
import { emailChannel } from 'loopzero-gateway-email'
import { feishuLarkChannel } from 'loopzero-gateway-feishu-lark'
import { googleChatChannel } from 'loopzero-gateway-google-chat'
import { imessageChannel } from 'loopzero-gateway-imessage'
import { ircChannel } from 'loopzero-gateway-irc'
import { lineChannel } from 'loopzero-gateway-line'
import { matrixChannel } from 'loopzero-gateway-matrix'
import { mattermostChannel } from 'loopzero-gateway-mattermost'
import { nextcloudTalkChannel } from 'loopzero-gateway-nextcloud-talk'
import { nostrChannel } from 'loopzero-gateway-nostr'
import { qqChannel } from 'loopzero-gateway-qq'
import { raftChannel } from 'loopzero-gateway-raft'
import { signalChannel } from 'loopzero-gateway-signal'
import { slackChannel } from 'loopzero-gateway-slack'
import { smsChannel } from 'loopzero-gateway-sms'
import { synologyChatChannel } from 'loopzero-gateway-synology-chat'
import { teamsChannel } from 'loopzero-gateway-teams'
import { telegramChannel } from 'loopzero-gateway-telegram'
import { tlonUrbitChannel } from 'loopzero-gateway-tlon-urbit'
import { twitchChannel } from 'loopzero-gateway-twitch'
import { wechatChannel } from 'loopzero-gateway-wechat'
import { wecomChannel } from 'loopzero-gateway-wecom'
import { whatsappChannel } from 'loopzero-gateway-whatsapp'
import { xChannel } from 'loopzero-gateway-x'
import { yuanbaoChannel } from 'loopzero-gateway-yuanbao'
import { zaloChannel } from 'loopzero-gateway-zalo'
import { zaloPersonalChannel } from 'loopzero-gateway-zalo-personal'

import { ChannelAccountsError, DEFAULT_ACCOUNT, requiredEnvChannelVariables, resolveEnvChannels } from 'loopzero-host/channel-accounts'
import type { EnvChannelReading, EnvChannelSettings, EnvChannelSpec } from 'loopzero-host/channel-accounts'

import { LoopClawConfigError } from '../control-plane/errors.js'

/** Every channel descriptor's `env` names are read behind this prefix: `TELEGRAM_TOKEN` is `LOOPCLAW_TELEGRAM_TOKEN`. */
const PREFIX = 'LOOPCLAW_'

/**
 * Tlon/Urbit: the ship name is proven by the Eyre session the adapter holds, and messages carry the
 * author's @p. The published `loopzero-gateway-tlon-urbit@0.1.0` descriptor does not declare it yet
 * (its source does), so LoopClaw states it here until that release is installed. Only the sender
 * trust reads this copy; the adapter is built from the published descriptor itself.
 */
const tlonUrbitAuthenticated: ChannelDescriptor = { ...tlonUrbitChannel, senderIdentity: 'authenticated' }

/**
 * The platforms LoopClaw runs, in the order the loop starts them, and how each reads its gateway
 * descriptor from the environment: the keys LoopClaw reads (in the order they are reported
 * missing), keys it requires beyond the descriptor's, its own variable names and which values the
 * output mask hides. WhatsApp's `verifyToken` is not an adapter option; the webhook route answers
 * Meta's subscription check with it, so it is required here and collected as a secret like the
 * rest. SMS goes through Twilio only (D6). Google Chat reads its service-account JSON key file, and
 * WhatsApp's Baileys backend is chosen in `specsFor`.
 */
const CHANNELS: Readonly<Record<SupportedPlatform, EnvChannelSpec>> = {
  telegram: { descriptor: telegramChannel, keys: ['token'] },
  discord: { descriptor: discordChannel, keys: ['token'] },
  slack: { descriptor: slackChannel, keys: ['botToken', 'appToken'] },
  matrix: { descriptor: matrixChannel, keys: ['homeserverUrl', 'accessToken', 'userId'] },
  mattermost: { descriptor: mattermostChannel, keys: ['baseUrl', 'accessToken'] },
  // The ports are optional (993 and 587 by default) and, being optional, not masked (OC-17).
  // One IMAP account: a labelled e-mail account is refused.
  email: {
    descriptor: emailChannel,
    keys: ['address', 'password', 'imapHost', 'smtpHost', 'imapPort', 'smtpPort'],
    singleAccount: true,
    label: 'e-mail',
  },
  line: { descriptor: lineChannel, keys: ['channelSecret', 'channelAccessToken'] },
  whatsapp: {
    descriptor: whatsappChannel,
    keys: ['accessToken', 'phoneNumberId', 'appSecret', 'verifyToken'],
    require: ['verifyToken'],
  },
  teams: { descriptor: teamsChannel, keys: ['clientId', 'clientSecret', 'tenantId'] },
  google_chat: {
    descriptor: googleChatChannel.variants?.file ?? googleChatChannel,
    keys: ['serviceAccountFile', 'audience'],
  },
  signal: { descriptor: signalChannel, keys: ['account', 'signalCliPath'] },
  imessage: { descriptor: imessageChannel, keys: ['cliPath', 'dbPath'], enabledBy: 'LOOPCLAW_IMESSAGE_ENABLED', mask: 'none' },
  raft: {
    descriptor: raftChannel,
    keys: ['command'],
    rename: { command: 'RAFT_CLI_PATH' },
    enabledBy: 'LOOPCLAW_RAFT_ENABLED',
    mask: 'none',
  },
  x: {
    descriptor: xChannel,
    keys: ['userId', 'username', 'clientId', 'clientSecret', 'refreshToken', 'allowFrom', 'bearerToken', 'guestDailyLimit'],
    mask: 'secret',
  },
  wechat: { descriptor: wechatChannel, keys: ['appId', 'appSecret', 'token'] },
  wecom: { descriptor: wecomChannel, keys: ['corpId', 'corpSecret', 'agentId', 'token', 'encodingAesKey'] },
  yuanbao: { descriptor: yuanbaoChannel, keys: ['appId', 'appSecret', 'callbackSecret'] },
  qq: { descriptor: qqChannel, keys: ['appId', 'appSecret'] },
  zalo: { descriptor: zaloChannel, keys: ['appId', 'oaSecretKey', 'accessToken'] },
  tlon_urbit: { descriptor: tlonUrbitChannel, keys: ['shipUrl', 'ship', 'code'] },
  sms: {
    descriptor: smsChannel,
    keys: ['accountSid', 'authToken', 'fromNumber', 'publicUrl'],
    rename: {
      accountSid: 'SMS_TWILIO_ACCOUNT_SID',
      authToken: 'SMS_TWILIO_AUTH_TOKEN',
      fromNumber: 'SMS_TWILIO_FROM_NUMBER',
    },
  },
  // OC-10: the gateway's further adapters. Each reads its required keys first, in the order they are
  // reported missing, then the optional ones; only the descriptor's secret fields are masked, since
  // a nick, a channel list or a relay URL in the output is what the operator needs to read.
  irc: {
    descriptor: ircChannel,
    keys: ['host', 'nick', 'channels', 'port', 'tls', 'username', 'realname', 'password', 'saslAccount', 'saslPassword'],
    mask: 'secret',
  },
  nextcloud_talk: { descriptor: nextcloudTalkChannel, keys: ['baseUrl', 'secret', 'port', 'path'], mask: 'secret' },
  nostr: { descriptor: nostrChannel, keys: ['secretKey', 'relays', 'ignoreBefore'], mask: 'secret' },
  feishu_lark: { descriptor: feishuLarkChannel, keys: ['appId', 'appSecret', 'domain'], mask: 'secret' },
  synology_chat: { descriptor: synologyChatChannel, keys: ['botToken', 'incomingUrl', 'path', 'port'] },
  twitch: { descriptor: twitchChannel, keys: ['accessToken', 'botUserId', 'broadcasterUserIds', 'eventSubUrl'], mask: 'secret' },
  zalo_personal: { descriptor: zaloPersonalChannel, keys: ['credentials'] },
  clickclack: { descriptor: clickclackChannel, keys: ['baseUrl', 'token', 'workspaceId', 'botUserId'], mask: 'secret' },
  buzz: { descriptor: buzzChannel, keys: ['baseUrl', 'token', 'workspaceId', 'botUserId'], mask: 'secret' },
}

/**
 * The platforms LoopClaw can run. Every map keyed by all platforms is keyed by this, so adding a
 * platform to the table above is what makes those maps demand a decision.
 */
export type SupportedPlatform = Extract<
  PlatformName,
  | 'telegram' | 'discord' | 'slack' | 'matrix' | 'mattermost' | 'email' | 'line' | 'whatsapp' | 'teams'
  | 'google_chat' | 'signal' | 'imessage' | 'raft' | 'x' | 'wechat' | 'wecom' | 'yuanbao' | 'qq' | 'zalo'
  | 'tlon_urbit' | 'sms' | 'irc' | 'nextcloud_talk' | 'nostr' | 'feishu_lark' | 'synology_chat' | 'twitch'
  | 'zalo_personal' | 'clickclack' | 'buzz'
>

/** What `descriptorFor` hands `createChannels`: the platform's descriptor, variant chosen. */
export function descriptorFor(platform: SupportedPlatform, settings: PlatformSettings): ChannelDescriptor {
  if (platform === 'whatsapp' && isBaileys(settings)) {
    return whatsappChannel.variants?.baileys ?? whatsappChannel
  }
  return CHANNELS[platform].descriptor
}

/**
 * Every platform's descriptor, in the order the loop starts them, as the sender trust reads them:
 * Tlon/Urbit with the sender identity its published descriptor does not declare yet.
 */
export function channelDescriptors(): readonly ChannelDescriptor[] {
  return SUPPORTED.map((platform) => (platform === 'tlon_urbit' ? tlonUrbitAuthenticated : CHANNELS[platform].descriptor))
}

/** The environment variable that picks WhatsApp's backend: `cloud` (the default) or `baileys` (QR-linked WhatsApp Web). */
const WHATSAPP_BACKEND_VARIABLE = 'LOOPCLAW_WHATSAPP_BACKEND'
/** Where the Baileys pairing is kept; defaults to `whatsapp-session` under `LOOPCLAW_STATE_DIR`. */
const WHATSAPP_SESSION_DIR_VARIABLE = 'LOOPCLAW_WHATSAPP_SESSION_DIR'
/** Optional X variable that is no descriptor field: a bad value is refused here with LoopClaw's own wording. */
const X_GUEST_DAILY_LIMIT_VARIABLE = 'LOOPCLAW_X_GUEST_DAILY_LIMIT'

/**
 * The settings one platform's descriptor is built from, keyed by the descriptor's config keys: the
 * trimmed text of each variable that is set. WhatsApp's Baileys backend has only `sessionDir`.
 */
export type PlatformSettings = EnvChannelSettings

/** The Baileys settings when WhatsApp is set up that way. */
export function isBaileys(settings: PlatformSettings): boolean {
  return 'sessionDir' in settings
}

/** The session directory, from the environment; undefined when neither it nor a state directory is set. */
export function whatsappSessionDir(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const explicit = (env[WHATSAPP_SESSION_DIR_VARIABLE] ?? '').trim()
  if (explicit !== '') return explicit
  const state = (env.LOOPCLAW_STATE_DIR ?? '').trim()
  return state === '' ? undefined : join(state, 'whatsapp-session')
}

/** Whether `LOOPCLAW_WHATSAPP_BACKEND` selects Baileys. Any other non-empty value is refused. */
function whatsappUsesBaileys(env: Readonly<Record<string, string | undefined>>): boolean {
  const backend = (env[WHATSAPP_BACKEND_VARIABLE] ?? '').trim().toLowerCase()
  if (backend === '' || backend === 'cloud') return false
  if (backend === 'baileys') return true
  throw new LoopClawConfigError(`${WHATSAPP_BACKEND_VARIABLE} must be cloud or baileys, not "${backend}"`, {
    variable: WHATSAPP_BACKEND_VARIABLE,
  })
}

/** WhatsApp through Baileys: a session directory in place of the cloud credentials; `undefined` reads the cloud descriptor. */
function readWhatsappBaileys(env: Readonly<Record<string, string | undefined>>, account: string): EnvChannelReading | undefined {
  if (!whatsappUsesBaileys(env)) return undefined
  const explicit = (env[WHATSAPP_SESSION_DIR_VARIABLE] ?? '').trim()
  const state = (env.LOOPCLAW_STATE_DIR ?? '').trim()
  // A labelled account keeps its own pairing beside the default one, never in it.
  const sessionDir =
    account === DEFAULT_ACCOUNT || explicit !== ''
      ? whatsappSessionDir(env)
      : state === ''
        ? undefined
        : join(state, `whatsapp-session-${account}`)
  if (sessionDir === undefined) return { missing: [WHATSAPP_SESSION_DIR_VARIABLE, 'LOOPCLAW_STATE_DIR'] }
  return { settings: { sessionDir }, secrets: [] }
}

/** `on` gives the Matrix adapter end-to-end encryption, with its crypto store under `LOOPCLAW_STATE_DIR` (OC-8). */
const MATRIX_ENCRYPTION_VARIABLE = 'LOOPCLAW_MATRIX_ENCRYPTION'
/** Optional password the crypto store is encrypted with; without it the store's files are readable by whoever reads the directory. */
const MATRIX_ENCRYPTION_PASSWORD_VARIABLE = 'LOOPCLAW_MATRIX_ENCRYPTION_PASSWORD'
const MATRIX_KEYS = [
  ['homeserverUrl', 'LOOPCLAW_MATRIX_HOMESERVER_URL'],
  ['accessToken', 'LOOPCLAW_MATRIX_ACCESS_TOKEN'],
  ['userId', 'LOOPCLAW_MATRIX_USER_ID'],
] as const

/** Whether the adapter of these Matrix settings encrypts. */
export function matrixEncrypts(settings: PlatformSettings): boolean {
  return 'encryptionStoreDir' in settings
}

/**
 * Matrix with `LOOPCLAW_MATRIX_ENCRYPTION=on`: the descriptor's three settings plus the crypto store
 * directory (`matrix-crypto`, or `matrix-crypto-<account>` for a labelled account, under the state
 * directory) and the optional store password. `undefined` reads the descriptor as usual.
 */
function readMatrixEncryption(env: Readonly<Record<string, string | undefined>>, account: string): EnvChannelReading | undefined {
  const value = (env[MATRIX_ENCRYPTION_VARIABLE] ?? '').trim()
  if (value === '' || value === 'off') return undefined
  if (value !== 'on') {
    throw new LoopClawConfigError(`${MATRIX_ENCRYPTION_VARIABLE} must be on or off, not "${value}"`, { variable: MATRIX_ENCRYPTION_VARIABLE })
  }
  const values = MATRIX_KEYS.map(([key, variable]) => [key, variable, (env[variable] ?? '').trim()] as const)
  const state = (env.LOOPCLAW_STATE_DIR ?? '').trim()
  const missing = [...values.filter(([, , read]) => read === '').map(([, variable]) => variable), ...(state === '' ? ['LOOPCLAW_STATE_DIR'] : [])]
  if (missing.length > 0) return { missing }
  const password = (env[MATRIX_ENCRYPTION_PASSWORD_VARIABLE] ?? '').trim()
  const settings: Record<string, string> = Object.fromEntries(values.map(([key, , read]) => [key, read]))
  settings.encryptionStoreDir = join(state, account === DEFAULT_ACCOUNT ? 'matrix-crypto' : `matrix-crypto-${account}`)
  if (password !== '') settings.encryptionPassword = password
  return { settings, secrets: [...values.map(([, , read]) => read), ...(password === '' ? [] : [password])] }
}

/** X: skipped without an allowlist entry, since the adapter would answer nobody; a bad guest limit refuses the start. */
function checkXSettings(settings: PlatformSettings): readonly string[] | undefined {
  if ((settings.allowFrom ?? '').split(',').every((entry) => entry.trim() === '')) return [`${PREFIX}X_ALLOW_FROM`]
  const limit = settings.guestDailyLimit
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
    throw new LoopClawConfigError(`${X_GUEST_DAILY_LIMIT_VARIABLE} must be a positive integer`, {
      variable: X_GUEST_DAILY_LIMIT_VARIABLE,
    })
  }
  return undefined
}

/** The table with LoopClaw's platform-specific reading: WhatsApp's backend, iMessage's host and X's allowlist. */
function specsFor(os: string): Readonly<Record<SupportedPlatform, EnvChannelSpec>> {
  return {
    ...CHANNELS,
    whatsapp: {
      ...CHANNELS.whatsapp,
      extraVariables: [WHATSAPP_BACKEND_VARIABLE, WHATSAPP_SESSION_DIR_VARIABLE],
      readAccount: readWhatsappBaileys,
    },
    imessage: {
      ...CHANNELS.imessage,
      checkSettings: () => {
        if (os === 'darwin') return undefined
        // iMessage needs Messages signed in on a Mac; refuse it elsewhere rather than loop on a missing `imsg`.
        throw new LoopClawConfigError(
          `iMessage runs only on macOS with Messages signed in (this is ${os}); unset LOOPCLAW_IMESSAGE_ENABLED`,
          { variable: 'LOOPCLAW_IMESSAGE_ENABLED' },
        )
      },
    },
    matrix: {
      ...CHANNELS.matrix,
      extraVariables: [MATRIX_ENCRYPTION_VARIABLE, MATRIX_ENCRYPTION_PASSWORD_VARIABLE],
      readAccount: readMatrixEncryption,
    },
    x: { ...CHANNELS.x, extraVariables: [X_GUEST_DAILY_LIMIT_VARIABLE], checkSettings: checkXSettings },
  }
}

/** A platform whose every variable is set, with the settings read from them. */
export interface ConfiguredPlatform {
  readonly platform: SupportedPlatform
  /** The labelled account these settings sign in as (OC-81); absent for the platform's unlabelled variables, its default account. */
  readonly account?: string
  readonly settings: PlatformSettings
}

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

const SUPPORTED = Object.keys(CHANNELS) as SupportedPlatform[]

/** The ten platforms of FR-001, in the order the loop starts them. */
export const PLATFORMS: readonly PlatformSpec[] = SUPPORTED.map((platform) => ({
  platform,
  variables: requiredEnvChannelVariables(CHANNELS[platform], PREFIX),
}))

/**
 * Split the environment into the platforms that can run and the ones skipped. A variable that is
 * unset, empty or only whitespace counts as missing (`export X=` in a shell yields `""`); a value
 * is passed on trimmed, so a trailing newline from an environment file never reaches an adapter.
 * A platform's unlabelled variables are its default account; each labelled set
 * (`LOOPCLAW_TELEGRAM_TOKEN__ALERTS`) adds one more account of it, after the default one (OC-81),
 * and a webhook platform's labelled account is served at `/webhooks/<platform>/<account>`. A labelled
 * set that lacks a variable, an invalid label and e-mail (one IMAP account) refuse the start with a
 * `LoopClawConfigError` naming the variable.
 */
export function resolvePlatforms(
  env: Readonly<Record<string, string | undefined>>,
  os: string = process.platform,
): ResolvedPlatforms {
  try {
    return resolveEnvChannels(specsFor(os), env, { prefix: PREFIX })
  } catch (error) {
    if (error instanceof ChannelAccountsError) {
      throw new LoopClawConfigError(error.message, { ...(error.subject === undefined ? {} : { variable: error.subject }) })
    }
    throw error
  }
}
