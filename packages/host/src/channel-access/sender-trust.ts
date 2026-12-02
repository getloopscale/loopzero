import { isAuthenticatedSender } from 'loopzero-gateway'
import type { ChannelDescriptor, PlatformName } from 'loopzero-gateway'

import { ChannelAccessError } from './errors.js'

/**
 * Which platforms an app runs and which of them authenticate the sender id a message carries,
 * as their gateway descriptors declare it (`senderIdentity`, CWE-290). Only a platform that
 * authenticates its sender can name an owner, an allowed sender or a broadcast member.
 */
export interface SenderTrust {
  /** Every platform the descriptors name, in the order given, authenticated or not. */
  readonly platforms: readonly PlatformName[]
  /** Whether a descriptor names `platform`. */
  knows(platform: string): platform is PlatformName
  /** Whether `platform` authenticates its sender. A platform no descriptor names is not trusted. */
  authenticates(platform: string): boolean
  /**
   * What on `platform` is not authenticated, for a refusal ("the caller id of a text message"),
   * or `undefined` when the platform authenticates its sender or is unknown.
   */
  doubtOf(platform: string): string | undefined
}

/** Options of `createSenderTrust`. */
export interface SenderTrustOptions {
  /**
   * The app's own wording of what is not authenticated, by platform, in place of the descriptor's.
   * Only for platforms that do not authenticate their sender: wording can never make one trusted,
   * and a text for an authenticated platform throws (`reason_for_authenticated_platform`).
   */
  readonly reasons?: Readonly<Partial<Record<string, string>>>
}

/** Authenticated only when the descriptor and every variant of it say so: one forgeable shape is enough to distrust it. */
function descriptorAuthenticates(descriptor: ChannelDescriptor): boolean {
  return (
    isAuthenticatedSender(descriptor) &&
    Object.values(descriptor.variants ?? {}).every((variant) => isAuthenticatedSender(variant))
  )
}

/** The descriptor's own text of what is forgeable, when it declares one. */
function declaredDoubt(descriptor: ChannelDescriptor): string | undefined {
  const identity = descriptor.senderIdentity
  return typeof identity === 'object' ? identity.unauthenticated : undefined
}

/**
 * The sender trust of the platforms `descriptors` describe, read from their `senderIdentity`. An
 * absent declaration is not trusted (fail closed). Two descriptors of one platform that disagree
 * throw a `ChannelAccessError` (`conflicting_sender_identity`), since no one can tell which holds.
 */
export function createSenderTrust(
  descriptors: Iterable<ChannelDescriptor>,
  options: SenderTrustOptions = {},
): SenderTrust {
  const trusted = new Map<PlatformName, boolean>()
  const doubts = new Map<PlatformName, string>()
  for (const descriptor of descriptors) {
    const { platform } = descriptor
    const authenticated = descriptorAuthenticates(descriptor)
    const known = trusted.get(platform)
    if (known !== undefined && known !== authenticated) {
      throw new ChannelAccessError(
        'conflicting_sender_identity',
        `Two ${platform} descriptors disagree on whether its sender is authenticated`,
      )
    }
    trusted.set(platform, authenticated)
    if (!authenticated && !doubts.has(platform)) {
      doubts.set(platform, declaredDoubt(descriptor) ?? `the sender id of a message on ${platform}`)
    }
  }
  for (const [platform, reason] of Object.entries(options.reasons ?? {})) {
    if (reason === undefined) continue
    if (trusted.get(platform as PlatformName) === true) {
      throw new ChannelAccessError(
        'reason_for_authenticated_platform',
        `A refusal text was given for ${platform}, whose descriptor declares its sender authenticated`,
      )
    }
    if (trusted.has(platform as PlatformName)) doubts.set(platform as PlatformName, reason)
  }
  const platforms = Object.freeze([...trusted.keys()])
  const knows = (platform: string): platform is PlatformName =>
    trusted.has(platform as PlatformName)
  return Object.freeze({
    platforms,
    knows,
    authenticates: (platform: string) => knows(platform) && trusted.get(platform) === true,
    doubtOf: (platform: string) => (knows(platform) ? doubts.get(platform) : undefined),
  })
}
