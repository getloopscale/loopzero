/**
 * `loopzero-host/channel-access`: who a multi-platform chat app serves, read from its environment.
 * Owners, the DM policy, group activation, the allowlist with access groups, broadcast groups and
 * runtime allowlist entries, all checked against the sender trust the gateway descriptors declare
 * (`senderIdentity`): a platform whose sender id can be forged never names an owner, an allowed
 * sender or a broadcast member. `createChannelAccessHook` enforces that policy on every inbound
 * message, with sender pairing and a runtime allowlist per scope.
 */
export { createChannelAccessHook, describeUnservedChannels } from './access-hook.js'
export type {
  ChannelAccessHookMessages,
  ChannelAccessHookOptions,
  RuntimeAllowedSenders,
  UnservedChannelsOptions,
} from './access-hook.js'
export { openAccountPairingStore, PairingStoreError } from './pairing-store.js'
export type {
  AccountPairings,
  AccountPairingStore,
  AccountPairingStoreOptions,
} from './pairing-store.js'
export { ChannelAccessError } from './errors.js'
export type { ChannelAccessErrorCode } from './errors.js'
export {
  isChannelOwner,
  readChannelAccessPolicy,
  requireBroadcastChannelsConfigured,
  runtimeAllowlistKey,
} from './policy.js'
export type {
  BroadcastGroup,
  BroadcastMember,
  ChannelAccessEnvOptions,
  ChannelAccessPolicy,
  RuntimeAllowlistOptions,
} from './policy.js'
export { createSenderTrust } from './sender-trust.js'
export type { SenderTrust, SenderTrustOptions } from './sender-trust.js'
