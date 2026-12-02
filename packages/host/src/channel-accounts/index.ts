/**
 * `loopzero-host/channel-accounts`: several accounts of one chat platform in one app (several bots
 * or numbers per channel), as OpenClaw runs them. Labelled settings (`<VARIABLE>__<ACCOUNT>`), the
 * receiving account stamped on each inbound event, and bindings that route by platform, account,
 * sender and channel with OpenClaw's precedence. `resolveEnvChannels` reads every platform's gateway
 * descriptor from the environment, default and labelled accounts alike.
 */
export {
  ACCOUNT_SEPARATOR,
  ANY_ACCOUNT,
  DEFAULT_ACCOUNT,
  accountAdapter,
  accountEnv,
  accountOf,
  channelKey,
  isAccountId,
  labelledAccounts,
  parseChannelKey,
  withAccount,
} from './accounts.js'
export type { AccountMessageEvent } from './accounts.js'
export {
  envChannelVariables,
  requiredEnvChannelVariables,
  resolveEnvChannels,
} from './env-channels.js'
export type {
  EnvChannel,
  EnvChannelReading,
  EnvChannelSettings,
  EnvChannelSpec,
  EnvChannels,
  EnvChannelsOptions,
  SkippedEnvChannel,
} from './env-channels.js'
export { ChannelAccountsError } from './errors.js'
export type { ChannelAccountsErrorCode } from './errors.js'
export { createAccountRouter, parseAccountRoute } from './router.js'
export type {
  AccountRoute,
  AccountRouteInput,
  AccountRouteMatch,
  AccountRouteTier,
  AccountRouter,
  AccountRouterOptions,
} from './router.js'
