import { senderKey } from 'loopzero-gateway'
import type { PlatformName } from 'loopzero-gateway'
import { DEFAULT_ACCOUNT, isAccountId } from 'loopzero-host/channel-accounts'

/** The key an owner or a sender is compared by; the gateway's, which folds e-mail addresses to lower case (EC-4). */
export { senderKey }

import type { SupportedPlatform } from '../channels/platforms.js'
import { LoopClawConfigError } from '../control-plane/errors.js'

/** What a DM from someone who is neither an owner nor paired gets (OC-18). */
export type DmPolicy = 'pairing' | 'allowlist' | 'open' | 'disabled'

/** Whether a group message must mention the bot to be answered. */
export type GroupActivation = 'mention' | 'always'

export interface BroadcastMember {
  readonly platform: PlatformName
  /** The labelled account the chat is reached through (OC-81); absent, the default account. */
  readonly account?: string
  readonly channelId: string
}

export interface BroadcastGroup {
  readonly name: string
  readonly members: readonly BroadcastMember[]
}

/** Who the instance serves and how it treats everyone else, read once at start (FR-001). */
export interface AuthorizationPolicy {
  /** `platform:senderId` keys; never one on an unauthenticated platform (see `isAuthenticatedSender`). */
  readonly owners: ReadonlySet<string>
  readonly dmPolicy: DmPolicy
  readonly groupActivation: GroupActivation
  readonly refusalText: string
  /** Always set under `pairing`; optional under the other three policies. */
  readonly stateDir: string | undefined
  readonly broadcastGroups: readonly BroadcastGroup[]
  /** `platform:senderId` keys named by LOOPCLAW_ALLOWLIST, directly or through an access group. Treated like paired senders. */
  readonly allowed: ReadonlySet<string>
}

/**
 * For each platform, why its sender id is NOT authenticated, or `null` when the platform
 * authenticates it. Keyed by every platform name, so a platform the gateway adds does not compile
 * until someone decides whether its sender can be an owner (CWE-290).
 */
const UNAUTHENTICATED_BECAUSE = {
  telegram: null,
  discord: null,
  slack: null,
  matrix: null,
  mattermost: null,
  // The From header is written by whoever sends the mail; the adapter checks no DKIM or SPF result.
  email: 'the From header of an e-mail',
  line: null,
  whatsapp: null,
  teams: null,
  // Chat signs every request and names the sender's user resource.
  google_chat: null,
  // signal-cli authenticates the sender's number; messages carry it.
  signal: null,
  // The Messages database also holds SMS relayed from the owner's iPhone, and imsg does not say
  // which service a message came through, so a handle may be a caller id anyone can set.
  imessage: 'the handle of a Messages chat',
  // A wake carries no author: its sender is the agent's own Raft profile, for every wake.
  raft: 'the sender of a Raft wake',
  // The adapter answers only allowlisted authors (or guests under a daily cap); messages carry the author's X id.
  x: null,
  // Each signs its webhook and names the sender by a platform id. Unverified against real accounts
  // (the packages say so); Yuanbao's header names are the package's own assumption.
  wechat: null,
  wecom: null,
  yuanbao: null,
  qq: null,
  zalo: null,
  // The ship name is proven by the Eyre session the adapter holds; messages carry the author's @p.
  tlon_urbit: null,
  // The Twilio signature proves the request came from Twilio, not who sent the text.
  sms: 'the caller id of a text message',
  // OC-10. These six are the ones whose gateway descriptor declares `senderIdentity: 'authenticated'`.
  feishu_lark: null,
  synology_chat: null,
  twitch: null,
  zalo_personal: null,
  clickclack: null,
  buzz: null,
  // The three below declare none, so their senders can chat and can never be an owner. A nick is
  // whoever took it first; the other two packages make no claim about the id they pass on.
  irc: 'the nick of an IRC message',
  nextcloud_talk: 'the actor id of a Nextcloud Talk message',
  nostr: 'the author key of a Nostr event',
} as const satisfies Record<SupportedPlatform, string | null>
const PLATFORMS = Object.keys(UNAUTHENTICATED_BECAUSE) as SupportedPlatform[]
const DM_POLICIES: readonly DmPolicy[] = ['pairing', 'allowlist', 'open', 'disabled']
const GROUP_ACTIVATIONS: readonly GroupActivation[] = ['mention', 'always']
const DEFAULT_REFUSAL_TEXT = 'This assistant answers its owner only.'

type Env = Readonly<Record<string, string | undefined>>

/** The value of `variable`, trimmed; an empty value reads as unset. */
function read(env: Env, variable: string): string | undefined {
  const value = env[variable]?.trim()
  return value === undefined || value === '' ? undefined : value
}

function oneOf<T extends string>(env: Env, variable: string, accepted: readonly T[], fallback: T): T {
  const value = read(env, variable) ?? fallback
  if ((accepted as readonly string[]).includes(value)) return value as T
  throw new LoopClawConfigError(`${variable} must be one of ${accepted.join(', ')}`, { variable })
}

function isPlatform(name: string): name is SupportedPlatform {
  return (PLATFORMS as readonly string[]).includes(name)
}

/**
 * Split `platform:id` at its FIRST colon, so a Matrix id keeps its own colons. The error names the
 * platform and never the id, which can identify a person.
 */
function splitAddress(entry: string, variable: string): { platform: SupportedPlatform; id: string } {
  const colon = entry.indexOf(':')
  // With no colon the whole entry may be the id itself, so it is never quoted.
  if (colon < 0) throw new LoopClawConfigError(`${variable} has an entry with no platform: prefix`, { variable })
  const platform = entry.slice(0, colon)
  const id = entry.slice(colon + 1).trim()
  if (!isPlatform(platform)) {
    throw new LoopClawConfigError(`${variable} names an unknown platform "${platform}"; use one of ${PLATFORMS.join(', ')}`, {
      variable,
    })
  }
  if (id === '') throw new LoopClawConfigError(`${variable} has a ${platform} entry with no id`, { variable })
  return { platform, id }
}

/**
 * Whether the platform's sender id can identify an owner or a paired sender. A platform this
 * module does not know is not trusted.
 */
export function platformAuthenticatesSender(platform: string): boolean {
  return isPlatform(platform) && UNAUTHENTICATED_BECAUSE[platform] === null
}

/** The policy's rule for who is an owner: a listed key on a platform that authenticates its sender. */
export function isPolicyOwner(policy: Pick<AuthorizationPolicy, 'owners'>, platform: string, senderId: string): boolean {
  return platformAuthenticatesSender(platform) && policy.owners.has(senderKey(platform, senderId))
}

/**
 * Refuse an entry on a platform whose sender id nothing authenticates. `refusal` says what the
 * entry may not do and `risk` what a forger could; the message never quotes the id.
 */
function requireAuthenticated(platform: SupportedPlatform, variable: string, refusal: string, risk: string): void {
  const doubt = UNAUTHENTICATED_BECAUSE[platform]
  if (doubt !== null) throw new LoopClawConfigError(`${variable} ${refusal}: ${doubt} is not authenticated, so ${risk}`, { variable })
}

function list(value: string | undefined, separator: string): string[] {
  return (value ?? '')
    .split(separator)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

function parseOwners(env: Env): ReadonlySet<string> {
  const variable = 'LOOPCLAW_OWNERS'
  const entries = list(read(env, variable), ',')
  if (entries.length === 0) {
    throw new LoopClawConfigError(`${variable} must name at least one platform:senderId`, { variable })
  }
  return new Set(entries.map((entry) => {
    const { platform, id } = splitAddress(entry, variable)
    requireAuthenticated(platform, variable, `cannot name an ${platform} owner`, 'anyone could write as the owner')
    return senderKey(platform, id)
  }))
}

function parseGroup(spec: string, variable: string): BroadcastGroup {
  const equals = spec.indexOf('=')
  const name = equals < 0 ? '' : spec.slice(0, equals).trim()
  if (name === '') throw new LoopClawConfigError(`${variable} has a group with no name=`, { variable })
  const members = list(spec.slice(equals + 1), ',').map((entry): BroadcastMember => {
    // `<platform>@<account>:<chat>` names the account the chat is reached through (OC-81).
    const colon = entry.indexOf(':')
    const at = entry.indexOf('@')
    const labelled = at >= 0 && (colon < 0 || at < colon)
    const account = labelled ? entry.slice(at + 1, colon < 0 ? undefined : colon).trim() : undefined
    if (account !== undefined && !isAccountId(account)) {
      throw new LoopClawConfigError(`${variable} has a member whose account is no lowercase account id`, { variable })
    }
    const { platform, id } = splitAddress(labelled ? entry.slice(0, at) + entry.slice(colon < 0 ? entry.length : colon) : entry, variable)
    // Every member's messages enter the shared thread, so a forgeable sender could write into it.
    requireAuthenticated(platform, variable, `cannot list an ${platform} channel`, 'anyone could write into the group')
    return { platform, ...(account === undefined || account === DEFAULT_ACCOUNT ? {} : { account }), channelId: id }
  })
  if (members.length < 2) {
    throw new LoopClawConfigError(`${variable} group "${name}" needs at least two channels`, { variable })
  }
  return { name, members }
}

function parseBroadcastGroups(env: Env): readonly BroadcastGroup[] {
  const variable = 'LOOPCLAW_BROADCAST_GROUPS'
  const groups = list(read(env, variable), ';').map((spec) => parseGroup(spec, variable))
  const names = new Set<string>()
  const channels = new Set<string>()
  for (const group of groups) {
    if (names.has(group.name)) throw new LoopClawConfigError(`${variable} names group "${group.name}" twice`, { variable })
    names.add(group.name)
    for (const member of group.members) {
      const key = senderKey(member.platform, member.channelId)
      if (channels.has(key)) {
        throw new LoopClawConfigError(`${variable} lists a ${member.platform} channel in two groups`, { variable })
      }
      channels.add(key)
    }
  }
  return groups
}

const ACCESS_GROUP_PREFIX = 'accessGroup:'

/** `LOOPCLAW_ACCESS_GROUPS`: `name=platform:id,platform:id;name2=...` into name -> sender keys. */
function parseAccessGroups(env: Env): ReadonlyMap<string, readonly string[]> {
  const variable = 'LOOPCLAW_ACCESS_GROUPS'
  const groups = new Map<string, readonly string[]>()
  for (const spec of list(read(env, variable), ';')) {
    const equals = spec.indexOf('=')
    const name = equals < 0 ? '' : spec.slice(0, equals).trim()
    if (name === '') throw new LoopClawConfigError(`${variable} has a group with no name=`, { variable })
    if (groups.has(name)) throw new LoopClawConfigError(`${variable} names group "${name}" twice`, { variable })
    const members = list(spec.slice(equals + 1), ',').map((entry) => {
      const { platform, id } = splitAddress(entry, variable)
      requireAuthenticated(platform, variable, `cannot list an ${platform} sender`, 'anyone could write as a member')
      return senderKey(platform, id)
    })
    groups.set(name, members)
  }
  return groups
}

/**
 * `LOOPCLAW_ALLOWLIST`: `platform:id` or `platform:accessGroup:<name>` entries. A group entry admits
 * the group's members on that platform only.
 */
function parseAllowlist(env: Env): ReadonlySet<string> {
  const variable = 'LOOPCLAW_ALLOWLIST'
  const groups = parseAccessGroups(env)
  const allowed = new Set<string>()
  for (const entry of list(read(env, variable), ',')) {
    const { platform, id } = splitAddress(entry, variable)
    requireAuthenticated(platform, variable, `cannot allow an ${platform} sender`, 'anyone could write as an allowed sender')
    if (!id.startsWith(ACCESS_GROUP_PREFIX)) {
      allowed.add(senderKey(platform, id))
      continue
    }
    const name = id.slice(ACCESS_GROUP_PREFIX.length).trim()
    const members = groups.get(name)
    if (members === undefined) throw new LoopClawConfigError(`${variable} names access group "${name}", which LOOPCLAW_ACCESS_GROUPS does not define`, { variable })
    for (const key of members) if (key.startsWith(`${platform}:`)) allowed.add(key)
  }
  return allowed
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
  const text = entry.trim()
  const colon = text.indexOf(':')
  if (colon < 0) throw new AllowlistEntryError('An entry is platform:senderId, as in telegram:123456.')
  const platform = text.slice(0, colon)
  const id = text.slice(colon + 1).trim()
  if (!isPlatform(platform)) throw new AllowlistEntryError(`"${platform}" is not a platform LoopClaw knows; use one of ${PLATFORMS.join(', ')}.`)
  if (id === '') throw new AllowlistEntryError(`The ${platform} entry has no sender id.`)
  if (id.startsWith(ACCESS_GROUP_PREFIX)) throw new AllowlistEntryError('Access groups are set with LOOPCLAW_ACCESS_GROUPS and LOOPCLAW_ALLOWLIST, not here.')
  const doubt = UNAUTHENTICATED_BECAUSE[platform]
  if (doubt !== null) throw new AllowlistEntryError(`An ${platform} sender cannot be allowed: ${doubt} is not authenticated, so anyone could write as them.`)
  return senderKey(platform, id)
}

/**
 * Read the authorization policy from the environment. The first bad value throws
 * `LoopClawConfigError` naming its variable, before anything is built.
 */
export function parseAuthorizationPolicy(env: Env): AuthorizationPolicy {
  const owners = parseOwners(env)
  const dmPolicy = oneOf(env, 'LOOPCLAW_DM_POLICY', DM_POLICIES, 'pairing')
  const groupActivation = oneOf(env, 'LOOPCLAW_GROUP_ACTIVATION', GROUP_ACTIVATIONS, 'mention')
  const stateDir = read(env, 'LOOPCLAW_STATE_DIR')
  if (dmPolicy === 'pairing' && stateDir === undefined) {
    throw new LoopClawConfigError('LOOPCLAW_STATE_DIR must name a directory under LOOPCLAW_DM_POLICY=pairing', {
      variable: 'LOOPCLAW_STATE_DIR',
    })
  }
  return Object.freeze({
    owners,
    dmPolicy,
    groupActivation,
    refusalText: read(env, 'LOOPCLAW_REFUSAL_TEXT') ?? DEFAULT_REFUSAL_TEXT,
    stateDir,
    broadcastGroups: parseBroadcastGroups(env),
    allowed: parseAllowlist(env),
  })
}

/** Every platform name an `/allowlist` entry or its `--channel` may name, authenticated or not. */
export function allowlistPlatforms(): readonly string[] {
  return PLATFORMS
}

/** `allowlistEntryKey` as `/allowlist` takes it: the key, or the refusal to give the owner. */
export function allowlistEntryOf(entry: string): { readonly key: string } | { readonly refusal: string } {
  try {
    return { key: allowlistEntryKey(entry) }
  } catch (error) {
    if (error instanceof AllowlistEntryError) return { refusal: error.message }
    throw error
  }
}
