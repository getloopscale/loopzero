import { senderKey } from 'loopzero-gateway'
import type { DmPolicy, GroupActivationMode, PlatformName } from 'loopzero-gateway'

import { DEFAULT_ACCOUNT, channelKey, isAccountId } from '../channel-accounts/accounts.js'

import { ChannelAccessError } from './errors.js'
import type { SenderTrust } from './sender-trust.js'

/** One chat of a broadcast group. */
export interface BroadcastMember {
  readonly platform: PlatformName
  /** The labelled account the chat is reached through; absent, the default account. */
  readonly account?: string
  readonly channelId: string
}

/** Chats that share one conversation thread. */
export interface BroadcastGroup {
  readonly name: string
  readonly members: readonly BroadcastMember[]
}

/** Who an app serves and how it treats everyone else, read once at start. */
export interface ChannelAccessPolicy {
  /** `platform:senderId` keys; never one on a platform that does not authenticate its sender. */
  readonly owners: ReadonlySet<string>
  /** What a DM from someone who is neither an owner nor paired gets. */
  readonly dmPolicy: DmPolicy
  /** Whether a group message must mention the bot to be answered. */
  readonly groupActivation: GroupActivationMode
  readonly refusalText: string
  /** Always set under `pairing`; optional under the other three policies. */
  readonly stateDir: string | undefined
  readonly broadcastGroups: readonly BroadcastGroup[]
  /** `platform:senderId` keys the allowlist names, directly or through an access group. Treated like paired senders. */
  readonly allowed: ReadonlySet<string>
}

/** Options of `readChannelAccessPolicy`. */
export interface ChannelAccessEnvOptions {
  /**
   * Put before every variable name: `APP_` reads `APP_OWNERS`, `APP_DM_POLICY`,
   * `APP_GROUP_ACTIVATION`, `APP_STATE_DIR`, `APP_REFUSAL_TEXT`, `APP_BROADCAST_GROUPS`,
   * `APP_ACCESS_GROUPS` and `APP_ALLOWLIST`.
   */
  readonly prefix: string
  /** The platforms entries may name, and which of them may name a sender. */
  readonly trust: SenderTrust
  /** What a refused stranger is told when `<prefix>REFUSAL_TEXT` is unset. */
  readonly defaultRefusalText?: string
}

/** Options of `runtimeAllowlistKey`. */
export interface RuntimeAllowlistOptions {
  readonly trust: SenderTrust
  /** The prefix of the app's access variables, named when an entry asks for an access group. */
  readonly prefix: string
  /** How a refusal names the app ("not a platform <appName> knows"). */
  readonly appName: string
}

const DM_POLICIES: readonly DmPolicy[] = ['pairing', 'allowlist', 'open', 'disabled']
const GROUP_ACTIVATIONS: readonly GroupActivationMode[] = ['mention', 'always']
/** The refusal text when the app gives none. */
const FALLBACK_REFUSAL_TEXT = 'This assistant answers its owner only.'
/** An allowlist id that names an access group: `telegram:accessGroup:family`. */
const ACCESS_GROUP_PREFIX = 'accessGroup:'

type Env = Readonly<Record<string, string | undefined>>

/** The value of `variable`, trimmed; an empty value reads as unset. */
function readTrimmed(env: Env, variable: string): string | undefined {
  const value = env[variable]?.trim()
  return value === undefined || value === '' ? undefined : value
}

function readChoice<T extends string>(
  env: Env,
  variable: string,
  accepted: readonly T[],
  fallback: T,
): T {
  const value = readTrimmed(env, variable) ?? fallback
  if ((accepted as readonly string[]).includes(value)) return value as T
  throw new ChannelAccessError(
    'invalid_choice',
    `${variable} must be one of ${accepted.join(', ')}`,
    variable,
  )
}

function splitList(value: string | undefined, separator: string): string[] {
  return (value ?? '')
    .split(separator)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

/**
 * Split `platform:id` at its FIRST colon, so a Matrix id keeps its own colons. The error names the
 * platform and never the id.
 */
function splitAddress(
  entry: string,
  variable: string,
  trust: SenderTrust,
): { platform: PlatformName; id: string } {
  const colon = entry.indexOf(':')
  // With no colon the whole entry may be the id itself, so it is never quoted.
  if (colon < 0)
    throw new ChannelAccessError(
      'invalid_address',
      `${variable} has an entry with no platform: prefix`,
      variable,
    )
  const platform = entry.slice(0, colon)
  const id = entry.slice(colon + 1).trim()
  if (!trust.knows(platform)) {
    throw new ChannelAccessError(
      'unknown_platform',
      `${variable} names an unknown platform "${platform}"; use one of ${trust.platforms.join(', ')}`,
      variable,
    )
  }
  if (id === '')
    throw new ChannelAccessError(
      'invalid_address',
      `${variable} has a ${platform} entry with no id`,
      variable,
    )
  return { platform, id }
}

/**
 * Refuse an entry on a platform whose sender id nothing authenticates. `refusal` says what the
 * entry may not do and `risk` what a forger could; the message never quotes the id.
 */
function requireAuthenticated(
  trust: SenderTrust,
  platform: PlatformName,
  variable: string,
  refusal: string,
  risk: string,
): void {
  if (trust.authenticates(platform)) return
  const doubt = trust.doubtOf(platform) ?? `the sender id of a message on ${platform}`
  throw new ChannelAccessError(
    'unauthenticated_sender',
    `${variable} ${refusal}: ${doubt} is not authenticated, so ${risk}`,
    variable,
  )
}

function readOwners(env: Env, prefix: string, trust: SenderTrust): ReadonlySet<string> {
  const variable = `${prefix}OWNERS`
  const entries = splitList(readTrimmed(env, variable), ',')
  if (entries.length === 0) {
    throw new ChannelAccessError(
      'missing_owner',
      `${variable} must name at least one platform:senderId`,
      variable,
    )
  }
  return new Set(
    entries.map((entry) => {
      const { platform, id } = splitAddress(entry, variable, trust)
      requireAuthenticated(
        trust,
        platform,
        variable,
        `cannot name an ${platform} owner`,
        'anyone could write as the owner',
      )
      return senderKey(platform, id)
    }),
  )
}

function readBroadcastGroup(spec: string, variable: string, trust: SenderTrust): BroadcastGroup {
  const equals = spec.indexOf('=')
  const name = equals < 0 ? '' : spec.slice(0, equals).trim()
  if (name === '')
    throw new ChannelAccessError('invalid_group', `${variable} has a group with no name=`, variable)
  const members = splitList(spec.slice(equals + 1), ',').map((entry): BroadcastMember => {
    // `<platform>@<account>:<chat>` names the account the chat is reached through.
    const colon = entry.indexOf(':')
    const at = entry.indexOf('@')
    const labelled = at >= 0 && (colon < 0 || at < colon)
    const accountEnd = colon < 0 ? entry.length : colon
    const account = labelled ? entry.slice(at + 1, accountEnd).trim() : undefined
    if (account !== undefined && !isAccountId(account)) {
      throw new ChannelAccessError(
        'invalid_group',
        `${variable} has a member whose account is no lowercase account id`,
        variable,
      )
    }
    const address = labelled ? entry.slice(0, at) + entry.slice(accountEnd) : entry
    const { platform, id } = splitAddress(address, variable, trust)
    // Every member's messages enter the shared thread, so a forgeable sender could write into it.
    requireAuthenticated(
      trust,
      platform,
      variable,
      `cannot list an ${platform} channel`,
      'anyone could write into the group',
    )
    return {
      platform,
      ...(account === undefined || account === DEFAULT_ACCOUNT ? {} : { account }),
      channelId: id,
    }
  })
  if (members.length < 2) {
    throw new ChannelAccessError(
      'invalid_group',
      `${variable} group "${name}" needs at least two channels`,
      variable,
    )
  }
  return { name, members }
}

function readBroadcastGroups(
  env: Env,
  prefix: string,
  trust: SenderTrust,
): readonly BroadcastGroup[] {
  const variable = `${prefix}BROADCAST_GROUPS`
  const groups = splitList(readTrimmed(env, variable), ';').map((spec) =>
    readBroadcastGroup(spec, variable, trust),
  )
  const names = new Set<string>()
  const channels = new Set<string>()
  for (const group of groups) {
    if (names.has(group.name)) {
      throw new ChannelAccessError(
        'duplicate_group',
        `${variable} names group "${group.name}" twice`,
        variable,
      )
    }
    names.add(group.name)
    for (const member of group.members) {
      const key = senderKey(member.platform, member.channelId)
      if (channels.has(key)) {
        throw new ChannelAccessError(
          'duplicate_group',
          `${variable} lists a ${member.platform} channel in two groups`,
          variable,
        )
      }
      channels.add(key)
    }
  }
  return groups
}

/** `<prefix>ACCESS_GROUPS`: `name=platform:id,platform:id;name2=...` into name -> sender keys. */
function readAccessGroups(
  env: Env,
  prefix: string,
  trust: SenderTrust,
): ReadonlyMap<string, readonly string[]> {
  const variable = `${prefix}ACCESS_GROUPS`
  const groups = new Map<string, readonly string[]>()
  for (const spec of splitList(readTrimmed(env, variable), ';')) {
    const equals = spec.indexOf('=')
    const name = equals < 0 ? '' : spec.slice(0, equals).trim()
    if (name === '')
      throw new ChannelAccessError(
        'invalid_group',
        `${variable} has a group with no name=`,
        variable,
      )
    if (groups.has(name))
      throw new ChannelAccessError(
        'duplicate_group',
        `${variable} names group "${name}" twice`,
        variable,
      )
    const members = splitList(spec.slice(equals + 1), ',').map((entry) => {
      const { platform, id } = splitAddress(entry, variable, trust)
      requireAuthenticated(
        trust,
        platform,
        variable,
        `cannot list an ${platform} sender`,
        'anyone could write as a member',
      )
      return senderKey(platform, id)
    })
    groups.set(name, members)
  }
  return groups
}

/**
 * `<prefix>ALLOWLIST`: `platform:id` or `platform:accessGroup:<name>` entries. A group entry admits
 * the group's members on that platform only.
 */
function readAllowlist(env: Env, prefix: string, trust: SenderTrust): ReadonlySet<string> {
  const variable = `${prefix}ALLOWLIST`
  const groups = readAccessGroups(env, prefix, trust)
  const allowed = new Set<string>()
  for (const entry of splitList(readTrimmed(env, variable), ',')) {
    const { platform, id } = splitAddress(entry, variable, trust)
    requireAuthenticated(
      trust,
      platform,
      variable,
      `cannot allow an ${platform} sender`,
      'anyone could write as an allowed sender',
    )
    if (!id.startsWith(ACCESS_GROUP_PREFIX)) {
      allowed.add(senderKey(platform, id))
      continue
    }
    const name = id.slice(ACCESS_GROUP_PREFIX.length).trim()
    const members = groups.get(name)
    if (members === undefined) {
      throw new ChannelAccessError(
        'undefined_access_group',
        `${variable} names access group "${name}", which ${prefix}ACCESS_GROUPS does not define`,
        variable,
      )
    }
    for (const key of members) if (key.startsWith(`${platform}:`)) allowed.add(key)
  }
  return allowed
}

/**
 * Read an app's access policy from its environment: owners, DM policy (default `pairing`), group
 * activation (default `mention`), state directory, refusal text, broadcast groups and the
 * allowlist with its access groups. The first bad value throws a `ChannelAccessError` naming its
 * variable, before anything is built. Every owner, allowlist entry, access group member and
 * broadcast member must be on a platform `trust` says authenticates its sender
 * (`unauthenticated_sender`), so a forged sender id can never act as one of them.
 */
export function readChannelAccessPolicy(
  env: Env,
  options: ChannelAccessEnvOptions,
): ChannelAccessPolicy {
  const { prefix, trust } = options
  const owners = readOwners(env, prefix, trust)
  const dmPolicyVariable = `${prefix}DM_POLICY`
  const dmPolicy = readChoice(env, dmPolicyVariable, DM_POLICIES, 'pairing')
  const groupActivation = readChoice(env, `${prefix}GROUP_ACTIVATION`, GROUP_ACTIVATIONS, 'mention')
  const stateDirVariable = `${prefix}STATE_DIR`
  const stateDir = readTrimmed(env, stateDirVariable)
  if (dmPolicy === 'pairing' && stateDir === undefined) {
    throw new ChannelAccessError(
      'missing_state_dir',
      `${stateDirVariable} must name a directory under ${dmPolicyVariable}=pairing`,
      stateDirVariable,
    )
  }
  return Object.freeze({
    owners,
    dmPolicy,
    groupActivation,
    refusalText:
      readTrimmed(env, `${prefix}REFUSAL_TEXT`) ??
      options.defaultRefusalText ??
      FALLBACK_REFUSAL_TEXT,
    stateDir,
    broadcastGroups: readBroadcastGroups(env, prefix, trust),
    allowed: readAllowlist(env, prefix, trust),
  })
}

/** Whether the sender is an owner: a listed key on a platform that authenticates its sender. */
export function isChannelOwner(
  policy: Pick<ChannelAccessPolicy, 'owners'>,
  trust: Pick<SenderTrust, 'authenticates'>,
  platform: string,
  senderId: string,
): boolean {
  return trust.authenticates(platform) && policy.owners.has(senderKey(platform, senderId))
}

/**
 * The key a runtime allowlist entry (`platform:senderId`, as an `/allowlist add` command takes it)
 * is kept and compared by, under the rules of `<prefix>ALLOWLIST`: a known platform, an id, and a
 * platform that authenticates its sender. An access group stays an environment setting, so a group
 * entry is refused. Throws a `ChannelAccessError` whose message can be shown to the owner as it is.
 */
export function runtimeAllowlistKey(entry: string, options: RuntimeAllowlistOptions): string {
  const { trust, prefix, appName } = options
  const text = entry.trim()
  const colon = text.indexOf(':')
  if (colon < 0)
    throw new ChannelAccessError(
      'invalid_address',
      'An entry is platform:senderId, as in telegram:123456.',
    )
  const platform = text.slice(0, colon)
  const id = text.slice(colon + 1).trim()
  if (!trust.knows(platform)) {
    throw new ChannelAccessError(
      'unknown_platform',
      `"${platform}" is not a platform ${appName} knows; use one of ${trust.platforms.join(', ')}.`,
    )
  }
  if (id === '')
    throw new ChannelAccessError('invalid_address', `The ${platform} entry has no sender id.`)
  if (id.startsWith(ACCESS_GROUP_PREFIX)) {
    throw new ChannelAccessError(
      'access_group_entry',
      `Access groups are set with ${prefix}ACCESS_GROUPS and ${prefix}ALLOWLIST, not here.`,
    )
  }
  if (!trust.authenticates(platform)) {
    const doubt = trust.doubtOf(platform) ?? `the sender id of a message on ${platform}`
    throw new ChannelAccessError(
      'unauthenticated_sender',
      `An ${platform} sender cannot be allowed: ${doubt} is not authenticated, so anyone could write as them.`,
    )
  }
  return senderKey(platform, id)
}

/**
 * Refuse a broadcast group that names a platform, or an account of one, with no configuration: its
 * messages could never arrive. `configured` holds `channelKey`s (`telegram`, `telegram@alerts`).
 * Throws a `ChannelAccessError` (`unconfigured_channel`) naming `<prefix>BROADCAST_GROUPS`.
 */
export function requireBroadcastChannelsConfigured(
  policy: Pick<ChannelAccessPolicy, 'broadcastGroups'>,
  configured: readonly string[],
  prefix: string,
): void {
  const variable = `${prefix}BROADCAST_GROUPS`
  for (const group of policy.broadcastGroups) {
    for (const { platform, account } of group.members) {
      const key = channelKey(platform, account ?? DEFAULT_ACCOUNT)
      if (!configured.includes(key)) {
        throw new ChannelAccessError(
          'unconfigured_channel',
          `${variable} group "${group.name}" names ${key}, which is not configured`,
          variable,
        )
      }
    }
  }
}
