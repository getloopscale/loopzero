import { senderKey } from 'loopzero-gateway'
import {
  ChannelAccessError,
  createSenderTrust,
  isChannelOwner,
  readChannelAccessPolicy,
  runtimeAllowlistKey,
} from 'loopzero-host/channel-access'
import type {
  BroadcastGroup,
  BroadcastMember,
  ChannelAccessPolicy,
  SenderTrust,
} from 'loopzero-host/channel-access'

/** The key an owner or a sender is compared by; the gateway's, which folds e-mail addresses to lower case (EC-4). */
export { senderKey }

import { channelDescriptors } from '../channels/platforms.js'
import type { SupportedPlatform } from '../channels/platforms.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { WEBCHAT_OWNER_SENDER } from '../webchat/chat-id.js'

/** What a DM from someone who is neither an owner nor paired gets (OC-18). */
export type DmPolicy = ChannelAccessPolicy['dmPolicy']

/** Whether a group message must mention the bot to be answered. */
export type GroupActivation = ChannelAccessPolicy['groupActivation']

export type { BroadcastGroup, BroadcastMember }

/** Who the instance serves and how it treats everyone else, read once at start (FR-001). */
export type AuthorizationPolicy = ChannelAccessPolicy

/** Every access variable is `LOOPCLAW_<NAME>`: `LOOPCLAW_OWNERS`, `LOOPCLAW_ALLOWLIST`, ... */
const PREFIX = 'LOOPCLAW_'
const DEFAULT_REFUSAL_TEXT = 'This assistant answers its owner only.'

/**
 * LoopClaw's wording of what each platform that does not authenticate its sender leaves forgeable.
 * Which platforms those are comes from the gateway descriptors (`senderIdentity`, CWE-290), never
 * from this table: a text here cannot make a platform trusted.
 */
const UNAUTHENTICATED_BECAUSE: Readonly<Partial<Record<SupportedPlatform, string>>> = {
  // The From header is written by whoever sends the mail; the adapter checks no DKIM or SPF result.
  email: 'the From header of an e-mail',
  // The Messages database also holds SMS relayed from the owner's iPhone, and imsg does not say
  // which service a message came through, so a handle may be a caller id anyone can set.
  imessage: 'the handle of a Messages chat',
  // A wake carries no author: its sender is the agent's own Raft profile, for every wake.
  raft: 'the sender of a Raft wake',
  // The Twilio signature proves the request came from Twilio, not who sent the text.
  sms: 'the caller id of a text message',
  // OC-10. These three declare no `senderIdentity`, so their senders can chat and can never be an
  // owner. A nick is whoever took it first; the other two packages make no claim about the id.
  irc: 'the nick of an IRC message',
  nextcloud_talk: 'the actor id of a Nextcloud Talk message',
  nostr: 'the author key of a Nostr event',
}

/** Which of LoopClaw's platforms authenticate their sender, as their gateway descriptors declare it. */
const TRUST = createSenderTrust(channelDescriptors(), { reasons: UNAUTHENTICATED_BECAUSE })

/** LoopClaw's sender trust, for the framework pieces that take one (`createChannelAccessHook`, `describeUnservedChannels`). */
export const loopClawSenderTrust: SenderTrust = TRUST

/**
 * Whether the platform's sender id can identify an owner or a paired sender. A platform this
 * module does not know is not trusted.
 */
export function platformAuthenticatesSender(platform: string): boolean {
  // The WebChat route names the sender itself: `owner` only for an owner's browser session (#52).
  if (platform === 'webchat') return true
  return TRUST.authenticates(platform)
}

/** The policy's rule for who is an owner: a listed key on a platform that authenticates its sender. */
export function isPolicyOwner(
  policy: Pick<AuthorizationPolicy, 'owners'>,
  platform: string,
  senderId: string,
): boolean {
  // Only the WebChat route builds `webchat` events, and it names the owner only for an owner's browser session (#52).
  if (platform === 'webchat') return senderId === WEBCHAT_OWNER_SENDER
  return isChannelOwner(policy, TRUST, platform, senderId)
}

/** An `/allowlist add|remove` entry that cannot name an allowed sender. The message never quotes the id. */
export class AllowlistEntryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AllowlistEntryError'
  }
}

/**
 * The key an `/allowlist` entry (`platform:senderId`) is kept and compared by, under the rules of
 * `LOOPCLAW_ALLOWLIST`: a known platform, an id, and a platform that authenticates its sender.
 * An access group stays a setting (`LOOPCLAW_ACCESS_GROUPS`), so a group entry is refused here.
 */
export function allowlistEntryKey(entry: string): string {
  try {
    return runtimeAllowlistKey(entry, { trust: TRUST, prefix: PREFIX, appName: 'LoopClaw' })
  } catch (error) {
    if (error instanceof ChannelAccessError) throw new AllowlistEntryError(error.message)
    throw error
  }
}

/**
 * Read the authorization policy from the environment. The first bad value throws
 * `LoopClawConfigError` naming its variable, before anything is built.
 */
export function parseAuthorizationPolicy(
  env: Readonly<Record<string, string | undefined>>,
): AuthorizationPolicy {
  try {
    return readChannelAccessPolicy(env, {
      prefix: PREFIX,
      trust: TRUST,
      defaultRefusalText: DEFAULT_REFUSAL_TEXT,
    })
  } catch (error) {
    // The framework's refusal, as LoopClaw's own configuration error naming the same variable.
    if (error instanceof ChannelAccessError)
      throw new LoopClawConfigError(error.message, { variable: error.variable })
    throw error
  }
}

/** Every platform name an `/allowlist` entry or its `--channel` may name, authenticated or not. */
export function allowlistPlatforms(): readonly string[] {
  return TRUST.platforms
}

/** `allowlistEntryKey` as `/allowlist` takes it: the key, or the refusal to give the owner. */
export function allowlistEntryOf(
  entry: string,
): { readonly key: string } | { readonly refusal: string } {
  try {
    return { key: allowlistEntryKey(entry) }
  } catch (error) {
    if (error instanceof AllowlistEntryError) return { refusal: error.message }
    throw error
  }
}
