import { join } from 'node:path'

import { configFromEnv } from 'loopzero-gateway'
import type { ChannelDescriptor, EnvOptions, EnvConfig, PlatformName } from 'loopzero-gateway'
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

import { LoopClawConfigError } from '../control-plane/errors.js'

/** Every channel descriptor's `env` names are read behind this prefix: `TELEGRAM_TOKEN` is `LOOPCLAW_TELEGRAM_TOKEN`. */
const PREFIX = 'LOOPCLAW_'

/**
 * How LoopClaw reads one platform's gateway descriptor from its environment. The descriptor names
 * the fields, which are secret and which are required; this says which of them LoopClaw reads, and
 * where LoopClaw's own variable names differ from the descriptor's.
 */
interface ChannelSpec {
  readonly descriptor: ChannelDescriptor
  /** The descriptor's config keys LoopClaw reads, in the order its variables are reported missing. */
  readonly keys: readonly string[]
  /** Keys the descriptor leaves optional that LoopClaw requires: a platform runs only when all of them are set (FR-003). */
  readonly required?: readonly string[]
  /** The descriptor's `env` names LoopClaw spells differently, by key and without the prefix. */
  readonly env?: Readonly<Record<string, string>>
  /** A flag that switches the platform on; it is no secret, and masking it would blank every "1" in the output. */
  readonly enabledBy?: string
  /** Which values the output mask hides: every value read (default), the descriptor's secret fields, or none. */
  readonly mask?: 'all' | 'secret' | 'none'
}

/**
 * The platforms LoopClaw runs, in the order the loop starts them. WhatsApp's `verifyToken` is not an
 * adapter option; the webhook route answers Meta's subscription check with it, so it is required
 * here and collected as a secret like the rest. SMS goes through Twilio only (D6). Google Chat reads
 * its service-account JSON key file, and WhatsApp's Baileys backend is chosen in `resolvePlatforms`.
 */
const CHANNELS: Readonly<Record<SupportedPlatform, ChannelSpec>> = {
  telegram: { descriptor: telegramChannel, keys: ['token'] },
  discord: { descriptor: discordChannel, keys: ['token'] },
  slack: { descriptor: slackChannel, keys: ['botToken', 'appToken'] },
  matrix: { descriptor: matrixChannel, keys: ['homeserverUrl', 'accessToken', 'userId'] },
  mattermost: { descriptor: mattermostChannel, keys: ['baseUrl', 'accessToken'] },
  email: { descriptor: emailChannel, keys: ['address', 'password', 'imapHost', 'smtpHost'] },
  line: { descriptor: lineChannel, keys: ['channelSecret', 'channelAccessToken'] },
  whatsapp: {
    descriptor: whatsappChannel,
    keys: ['accessToken', 'phoneNumberId', 'appSecret', 'verifyToken'],
    required: ['verifyToken'],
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
    env: { command: 'RAFT_CLI_PATH' },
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
    env: {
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
export type PlatformSettings = Readonly<Record<string, string>>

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

/** A platform whose every variable is set, with the settings read from them. */
export interface ConfiguredPlatform {
  readonly platform: SupportedPlatform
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

/** The descriptor narrowed to the keys LoopClaw reads: the gateway reads every field, and LoopClaw sets only these. */
function narrowed(spec: ChannelSpec): ChannelDescriptor {
  return { ...spec.descriptor, config: spec.descriptor.config.filter((field) => spec.keys.includes(field.key)) }
}

/** The gateway's reading options for one platform: the prefix, LoopClaw's own variable names and its extra required keys. */
function readingOptions(spec: ChannelSpec): EnvOptions {
  const rename = Object.fromEntries(Object.entries(spec.env ?? {}).map(([key, name]) => [key, PREFIX + name]))
  return { prefix: PREFIX, rename, ...(spec.required === undefined ? {} : { require: spec.required }) }
}

/** The platform's settings read from the environment, the variables it lacks (in `keys` order) and its secrets. */
function readSpec(spec: ChannelSpec, env: Readonly<Record<string, string | undefined>>): EnvConfig {
  const descriptor = narrowed(spec)
  const read = configFromEnv(descriptor, env, readingOptions(spec))
  const order = (name: string): number => spec.keys.findIndex((key) => variableOf(spec, key) === name)
  return { ...read, missing: [...read.missing].sort((a, b) => order(a) - order(b)) }
}

/** The environment variable of one key, prefix included; undefined for a key the descriptor has no variable for. */
function variableOf(spec: ChannelSpec, key: string): string | undefined {
  const renamed = spec.env?.[key]
  if (renamed !== undefined) return PREFIX + renamed
  const env = spec.descriptor.config.find((field) => field.key === key)?.env
  return env === undefined ? undefined : PREFIX + env
}

/** The keys that must be set for the platform to run: the descriptor's required ones and the spec's own. */
function requiredKeys(spec: ChannelSpec): string[] {
  return narrowed(spec).config.filter((field) => field.required || (spec.required?.includes(field.key) ?? false)).map((field) => field.key)
}

/** The ten platforms of FR-001, in the order the loop starts them. */
export const PLATFORMS: readonly PlatformSpec[] = SUPPORTED.map((platform) => {
  const spec = CHANNELS[platform]
  const variables = requiredKeys(spec).flatMap((key) => variableOf(spec, key) ?? [])
  return { platform, variables: spec.enabledBy === undefined ? variables : [spec.enabledBy] }
})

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
  for (const platform of SUPPORTED) {
    if (platform === 'whatsapp' && whatsappUsesBaileys(env)) {
      const sessionDir = whatsappSessionDir(env)
      if (sessionDir === undefined) skipped.push({ platform, missing: [WHATSAPP_SESSION_DIR_VARIABLE, 'LOOPCLAW_STATE_DIR'] })
      else configured.push({ platform, settings: { sessionDir } })
      continue
    }
    const spec = CHANNELS[platform]
    if (spec.enabledBy !== undefined && (env[spec.enabledBy] ?? '').trim() === '') {
      skipped.push({ platform, missing: [spec.enabledBy] })
      continue
    }
    const read = readSpec(spec, env)
    if (read.missing.length > 0) {
      skipped.push({ platform, missing: read.missing })
      continue
    }
    if (platform === 'imessage' && os !== 'darwin') {
      // iMessage needs Messages signed in on a Mac; refuse it elsewhere rather than loop on a missing `imsg`.
      throw new LoopClawConfigError(
        `iMessage runs only on macOS with Messages signed in (this is ${os}); unset LOOPCLAW_IMESSAGE_ENABLED`,
        { variable: 'LOOPCLAW_IMESSAGE_ENABLED' },
      )
    }
    if (platform === 'x') {
      // The adapter would answer nobody without an allowlist entry.
      if ((read.config.allowFrom ?? '').split(',').every((entry) => entry.trim() === '')) {
        skipped.push({ platform, missing: [`${PREFIX}X_ALLOW_FROM`] })
        continue
      }
      const limit = read.config.guestDailyLimit
      if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
        throw new LoopClawConfigError(`${X_GUEST_DAILY_LIMIT_VARIABLE} must be a positive integer`, {
          variable: X_GUEST_DAILY_LIMIT_VARIABLE,
        })
      }
    }
    configured.push({ platform, settings: read.config })
    if (spec.mask === 'secret') secrets.push(...read.secrets)
    else if (spec.mask !== 'none') {
      // Every required value is masked, secret or not; an optional one (a binary path) is not.
      const required = requiredKeys(spec)
      secrets.push(...required.flatMap((key) => read.config[key] ?? []))
    }
  }
  return { configured, skipped, secrets }
}
