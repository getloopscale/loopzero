import { AsyncLocalStorage } from 'node:async_hooks'

import { createAccessPolicyHook, redactSecrets } from 'loopzero-gateway'
import type {
  DmPolicy,
  GatewayHook,
  HookDecision,
  MessageEvent,
  PairingStore,
  PreInboundContext,
} from 'loopzero-gateway'

import { accountOf } from '../channel-accounts/accounts.js'
import type { SkippedEnvChannel } from '../channel-accounts/env-channels.js'
import type { AllowlistScope } from '../chat-commands/runtime-allowlist.js'

import type { AccountPairingStore } from './pairing-store.js'
import { isChannelOwner } from './policy.js'
import type { ChannelAccessPolicy } from './policy.js'
import type { SenderTrust } from './sender-trust.js'

/** Every reply text the access hook sends. */
export interface ChannelAccessHookMessages {
  /** The reply to a stranger's direct message under `pairing`; receives the issued six-digit code. */
  readonly pairingCode: (code: string) => string
  /** An owner's `/approve` with an unknown, expired or malformed code, or with no code at all. */
  readonly invalidCode: string
  /** An owner's `/approve` whose pairing the store could not save. */
  readonly failedSave: string
  /** An owner's `/approve` that paired the sender. */
  readonly paired: string
  /** An owner's `/approve` while the app keeps no pairing store. */
  readonly pairingOff: string
}

/** Senders an owner allowed at run time (`/allowlist add`), by scope and, optionally, by account. */
export interface RuntimeAllowedSenders {
  /** The `platform:senderId` keys admitted in direct messages (`dm`) or in groups (`group`). */
  list(scope: AllowlistScope): readonly string[]
  /**
   * The keys admitted in `scope` on `account`, the bot account that received the message
   * (`accountOf`). Present, it is read in place of `list`, so an entry for one account never admits
   * its sender on another; a `RuntimeAllowlist` provides it.
   */
  admitted?(scope: AllowlistScope, account: string): readonly string[]
  /** Compared on every message; a new value makes the hook read `list` again. */
  readonly revision: number
}

/** Options of `createChannelAccessHook`. */
export interface ChannelAccessHookOptions {
  /** Owners, the static allowlist, the DM policy and the refusal text, as `readChannelAccessPolicy` reads them. */
  readonly policy: Pick<ChannelAccessPolicy, 'owners' | 'allowed' | 'dmPolicy' | 'refusalText'>
  /** Which platforms authenticate their sender. No other platform names an owner, an allowed or a paired sender. */
  readonly trust: Pick<SenderTrust, 'authenticates'>
  /**
   * Where pairings are issued and kept. Absent, the `pairing` DM policy refuses as `allowlist`
   * does, and an owner's `/approve` is answered with `messages.pairingOff`. A store kept per
   * account (`openAccountPairingStore`) issues a code for the account that received the stranger's
   * message and admits a pairing on its own account only.
   */
  readonly pairing?: PairingStore | Pick<AccountPairingStore, 'approve' | 'forAccount'>
  /** Reply texts; each one left out keeps the default wording. */
  readonly messages?: Partial<ChannelAccessHookMessages>
  /** The hook's name, which also starts every line it logs. Default `channel-access`. */
  readonly name?: string
  /** The clock the once-an-hour refusal limit reads. Default `Date.now`. */
  readonly clock?: () => number
  /**
   * True when a bare `/approve` (or `/approve always`) in the event's chat answers something else
   * that waits there, such as an exec approval: the hook then passes it on instead of reading it
   * as a pairing command without its code.
   */
  readonly approvalPending?: (event: MessageEvent) => boolean
  /** Where a failure of the hook is reported, already redacted. Default: standard error. */
  readonly write?: (line: string) => void
  /**
   * Senders an owner allowed at run time: a `dm` entry is admitted in direct messages only and a
   * `group` entry in groups only, where `policy.allowed` is admitted in both. Read again whenever
   * its `revision` moves, so a change holds from the next message.
   */
  readonly runtimeAllowed?: RuntimeAllowedSenders
}

const DEFAULT_HOOK_NAME = 'channel-access'
const DEFAULT_MESSAGES: ChannelAccessHookMessages = {
  pairingCode: (code) =>
    `Pairing code: ${code}. Ask the owner to send /approve ${code} in a direct message.`,
  invalidCode: 'That code is not valid or has expired.',
  failedSave: 'The pairing could not be saved.',
  paired: 'Paired.',
  pairingOff: 'Pairing is off: this app keeps no pairing store.',
}
/** The command word alone or followed by whitespace; `/approver` is not it. */
const APPROVE_COMMAND = /^\/approve(\s|$)/
/** `/approve always`; with a bare `/approve`, what answers a pending approval rather than a pairing code. */
const APPROVE_ALWAYS = /^\/approve\s+always$/
const APPROVE_WITH_CODE = /^\/approve\s+\d{6}$/
/** What the gateway hook puts before the reason of a failure it caught. */
const GATEWAY_FAILURE_PREFIX = 'access-policy: hook failed: '
const SILENT: HookDecision = { block: true }

function writeToStandardError(line: string): void {
  process.stderr.write(`${line}\n`)
}

/** Whether `text` (trimmed) answers a pending approval: a bare `/approve` or `/approve always`. */
function answersPendingApproval(text: string): boolean {
  return text === '/approve' || APPROVE_ALWAYS.test(text)
}

/**
 * The `pre_inbound` hook that decides who reaches the agent of a multi-platform chat app, built on
 * the gateway's `createAccessPolicyHook`:
 *
 * - An owner, a paired sender and a sender of `policy.allowed` go on, in direct messages and in
 *   groups; a runtime entry goes on in its own scope only.
 * - A stranger's direct message is answered as `policy.dmPolicy` says: a pairing code, the refusal
 *   text (at most once an hour per sender), silence, or, under `open`, let through. A stranger in
 *   a group is never answered.
 * - A platform `trust` does not authenticate names no owner, allowed or paired sender, and its
 *   messages are dropped silently, except a direct message under `open`.
 * - An owner's `/approve <code>` in a direct message pairs the sender. A bare `/approve` there is
 *   answered as an invalid code unless `approvalPending` says it answers something else; an owner's
 *   `/approve` in a group goes on to the agent untouched.
 * - After the pairing store fails to issue a code, the hook starts over, so that sender gets a code
 *   on the next message instead of an hour of silence.
 *
 * Group activation (mention or always) is not decided here: run the gateway's
 * `groupActivationHook`, or the app's own, after this hook. The hook never throws on a message: a
 * failure blocks silently and is reported, redacted, through `write`.
 */
export function createChannelAccessHook(options: ChannelAccessHookOptions): GatewayHook {
  const { policy, pairing, trust } = options
  const name = options.name ?? DEFAULT_HOOK_NAME
  // Field by field, so an entry given as `undefined` keeps its default too.
  const given = options.messages ?? {}
  const messages: ChannelAccessHookMessages = {
    pairingCode: given.pairingCode ?? DEFAULT_MESSAGES.pairingCode,
    invalidCode: given.invalidCode ?? DEFAULT_MESSAGES.invalidCode,
    failedSave: given.failedSave ?? DEFAULT_MESSAGES.failedSave,
    paired: given.paired ?? DEFAULT_MESSAGES.paired,
    pairingOff: given.pairingOff ?? DEFAULT_MESSAGES.pairingOff,
  }
  const owns = (event: MessageEvent): boolean =>
    isChannelOwner(policy, trust, event.platform, event.sender.id)
  const isDm = (event: MessageEvent): boolean => event.channel.type === 'dm'
  // A key with no platform (no colon) is never trusted: its platform reads as the empty string.
  const authenticated = (keys: ReadonlySet<string>): Set<string> =>
    new Set(
      [...keys].filter((key) => trust.authenticates(key.slice(0, Math.max(key.indexOf(':'), 0)))),
    )

  // The gateway records a refusal before it asks the store for a code, so a failed issue() would
  // silence the sender for the hour. Counting failures lets the hook start over without that memory.
  let issueFailures = 0
  // A store kept per account (`openAccountPairingStore`) is read as the receiving account sees it.
  const issuingFor = (account: string): PairingStore | undefined => {
    if (pairing === undefined) return undefined
    const store = 'forAccount' in pairing ? pairing.forAccount(account) : pairing
    return {
      issue: (platform, senderId) => {
        try {
          return store.issue(platform, senderId)
        } catch (error) {
          issueFailures += 1
          throw error
        }
      },
      approve: (code) => store.approve(code),
      isPaired: (platform, senderId) => store.isPaired(platform, senderId),
    }
  }
  // The platform of the event being decided, so a line the gateway hook writes names it too.
  const platformOfEvent = new AsyncLocalStorage<string>()
  // A log sink that throws must not turn the silent block into the runner's chat reply.
  const log = (line: string): void => {
    const platform = platformOfEvent.getStore() ?? 'unknown'
    try {
      ;(options.write ?? writeToStandardError)(
        `${name}: ${platform}: ${line.replace(GATEWAY_FAILURE_PREFIX, '')}`,
      )
    } catch {
      process.stderr.write(
        `${name}: ${platform}: the hook failed and its log line could not be written\n`,
      )
    }
  }

  const runtimeKeys = (scope: AllowlistScope, account: string): readonly string[] => {
    const runtime = options.runtimeAllowed
    if (runtime === undefined) return []
    return runtime.admitted === undefined ? runtime.list(scope) : runtime.admitted(scope, account)
  }
  const buildFor = (scope: AllowlistScope, account: string): GatewayHook => {
    const issuing = issuingFor(account)
    return createAccessPolicyHook({
      owners: authenticated(policy.owners),
      allowed: authenticated(new Set([...policy.allowed, ...runtimeKeys(scope, account)])),
      // Without a store `pairing` cannot issue codes: the refusal text answers instead.
      dm: policy.dmPolicy === 'pairing' && pairing === undefined ? 'allowlist' : policy.dmPolicy,
      groups: 'silent',
      isAuthenticated: (platform) => trust.authenticates(platform),
      ...(issuing === undefined ? {} : { pairing: issuing }),
      refusalText: policy.refusalText,
      messages,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      write: log,
      passThrough: (event) => {
        // The owner's group `/approve` is not a pairing: it goes on, as every other owner message does.
        if (owns(event)) return !isDm(event)
        return policy.dmPolicy === 'open' && isDm(event)
      },
    })
  }
  // One gateway policy per scope and receiving account: a direct message is decided against the
  // `dm` entries of its account and a group message against the `group` ones. Only a `dm` one ever
  // issues a pairing code. Built when an account's first message arrives, and all dropped together
  // when the runtime list changes; the accounts are the app's own, so the map stays small.
  let gateways = new Map<string, GatewayHook>()
  let allowedRevision = options.runtimeAllowed?.revision
  const gatewayFor = (scope: AllowlistScope, account: string): GatewayHook => {
    const key = `${scope}\u0000${account}`
    const held = gateways.get(key)
    if (held !== undefined) return held
    const built = buildFor(scope, account)
    gateways.set(key, built)
    return built
  }
  const decideByGateway = async (context: PreInboundContext): Promise<HookDecision | undefined> => {
    if (
      options.runtimeAllowed !== undefined &&
      options.runtimeAllowed.revision !== allowedRevision
    ) {
      allowedRevision = options.runtimeAllowed.revision
      gateways = new Map()
    }
    const failures = issueFailures
    const gateway = gatewayFor(isDm(context.event) ? 'dm' : 'group', accountOf(context.event))
    const decision = await gateway.pre_inbound?.(context)
    if (issueFailures !== failures) gateways = new Map()
    return decision ?? undefined
  }

  const decide = async (context: PreInboundContext): Promise<HookDecision | undefined> => {
    const { event } = context
    try {
      const text = event.text.trim()
      if (
        owns(event) &&
        isDm(event) &&
        APPROVE_COMMAND.test(text) &&
        !(options.approvalPending?.(event) === true && answersPendingApproval(text))
      ) {
        if (pairing === undefined) return { block: true, message: messages.pairingOff }
        // The gateway lets a bare `/approve` through to the agent; here it is a pairing command without its code.
        if (!APPROVE_WITH_CODE.test(text)) return { block: true, message: messages.invalidCode }
      }
      return await decideByGateway(context)
    } catch (error) {
      // Never thrown on: the runner would answer "hook failed" into the chat, a group included.
      log(redactSecrets(error instanceof Error ? `${error.name}: ${error.message}` : String(error)))
      return SILENT
    }
  }

  return {
    name,
    pre_inbound: (context) => platformOfEvent.run(context.event.platform, () => decide(context)),
  }
}

/** Options of `describeUnservedChannels`. */
export interface UnservedChannelsOptions {
  /** The platforms left unconfigured, as `resolveEnvChannels` reports them. */
  readonly skipped: readonly Pick<SkippedEnvChannel, 'platform' | 'missing'>[]
  /** Every configured account; a platform with two accounts is named twice. */
  readonly configured: readonly { readonly platform: string }[]
  readonly dmPolicy: DmPolicy
  readonly trust: Pick<SenderTrust, 'authenticates'>
  /** The prefix of the app's variables, named in the line (`<prefix>DM_POLICY`). */
  readonly prefix: string
}

/**
 * One line per platform left unconfigured, and one per configured account no sender can reach
 * under the DM policy: only `open` admits a sender on a platform that does not authenticate it,
 * so under the other policies such a channel serves nobody. Lines name variables, never values.
 */
export function describeUnservedChannels(options: UnservedChannelsOptions): string[] {
  const lines = options.skipped.map(
    ({ platform, missing }) => `${platform}: not configured (missing ${missing.join(', ')})`,
  )
  if (options.dmPolicy === 'open') return lines
  for (const { platform } of options.configured) {
    if (options.trust.authenticates(platform)) continue
    lines.push(
      `${platform}: no sender can be admitted under ${options.prefix}DM_POLICY=${options.dmPolicy}: its sender id is not authenticated, so its messages are dropped without a reply`,
    )
  }
  return lines
}
