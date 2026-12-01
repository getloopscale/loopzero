/**
 * `loopzero-host/channel-accounts`: several accounts of one chat platform in one app (several bots
 * or numbers per channel), as OpenClaw runs them. Labelled settings (`<VARIABLE>__<ACCOUNT>`), the
 * receiving account stamped on each inbound event, and bindings that route by platform, account,
 * sender and channel with OpenClaw's precedence.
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
