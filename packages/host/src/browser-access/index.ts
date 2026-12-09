/**
 * `loopzero-host/browser-access`: let a browser into an app without the app's master token.
 *
 * - Pairing by code: a browser with no credential shows a short code, an owner approves it from a
 *   surface they already hold, and the browser gets a revocable session cookie of its own.
 * - Telegram Mini App: `initData` checked as Telegram specifies, the user mapped to an owner, and the
 *   same kind of session issued.
 * - One session store (a 0600 JSON file holding digests only), the HTTP routes both use, and an
 *   owner route to list, approve and revoke.
 */
export { BrowserAccessError } from './errors.js'
export type { BrowserAccessErrorCode } from './errors.js'
export { openBrowserSessionStore } from './session-store.js'
export type {
  BrowserSession,
  BrowserSessionKind,
  BrowserSessionStore,
  BrowserSessionStoreOptions,
  IssueBrowserSessionInput,
  IssuedBrowserSession,
} from './session-store.js'
export { createBrowserPairing, normalizePairingCode } from './browser-pairing.js'
export type {
  ApprovalResult,
  BrowserPairing,
  BrowserPairingOptions,
  ClaimResult,
  PairingRequest,
  PendingBrowser,
} from './browser-pairing.js'
export { signTelegramInitData, verifyTelegramInitData } from './telegram-init-data.js'
export type {
  TelegramInitDataCheck,
  TelegramInitDataRefusal,
  TelegramWebAppUser,
  VerifiedTelegramInitData,
  VerifyTelegramInitDataOptions,
} from './telegram-init-data.js'
export { createSignInLinks } from './sign-in-links.js'
export type {
  IssuedSignInTicket,
  SignInLinks,
  SignInLinksOptions,
  SignInTicketResult,
} from './sign-in-links.js'
export { createMiniAppLaunchTickets, miniAppLaunchUrl } from './launch-tickets.js'
export type {
  IssuedLaunchTicket,
  LaunchTicketCheck,
  MiniAppLaunchTickets,
  MiniAppLaunchTicketsOptions,
} from './launch-tickets.js'
export {
  assertMiniAppUrl,
  createTelegramMiniAppSignIn,
  setTelegramMenuButton,
} from './telegram-mini-app.js'
export type {
  MiniAppSignInResult,
  TelegramMenuButtonOptions,
  TelegramMiniAppSignIn,
  TelegramMiniAppSignInOptions,
} from './telegram-mini-app.js'
export {
  miniAppContentSecurityPolicy,
  renderMiniAppShell,
  TELEGRAM_WEB_APP_SCRIPT,
} from './mini-app-page.js'
export type {
  MiniAppPolicyOptions,
  MiniAppShellOptions,
  TelegramThemeParam,
} from './mini-app-page.js'
export { createKeyedRateLimiter } from './keyed-rate-limit.js'
export type { KeyedRateLimiter, KeyedRateLimiterOptions, RateDecision } from './keyed-rate-limit.js'
export { createBrowserAccess, DEFAULT_SIGN_IN_RATE_LIMIT, describeBrowser } from './routes.js'
export type {
  BrowserAccess,
  BrowserAccessOptions,
  BrowserAccessPaths,
  MiniAppPageOptions,
} from './routes.js'
export { browserAccessAdminRoute } from './admin-route.js'
export type { BrowserAccessAdminOptions } from './admin-route.js'
