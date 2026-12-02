/**
 * `loopzero-host/reply-output`: how a channel assistant's reply leaves for one chat platform.
 *
 * - Display tiers: how much of a turn's progress each platform shows (`resolveDisplay`,
 *   `readDisplayConfig`) and the lines a turn sends under them (`createProgressGate`).
 * - A per-conversation mode set by a chat command (`createConversationModeHook`), such as the
 *   `/usage` footer mode; the footer text itself is `formatUsageFooter` in `loopzero-agents/usage`.
 * - Delivery: a reply that fails loudly when the platform refuses it (`deliverReply`), attachments
 *   with a text fallback where the adapter cannot send files (`replyWithAttachments`), and a turn's
 *   abort signal on every send of its agent (`withSendOptions`).
 *
 * Chunking and markdown dialect stay with the platform adapters and `loopzero-gateway`'s
 * `toDialect`; this subpath neither splits nor translates.
 */
export {
  DISPLAY_TIER_DEFAULTS,
  PLATFORM_DISPLAY_DEFAULTS,
  PLATFORM_DISPLAY_TIERS,
  readDisplayConfig,
  resolveDisplay,
  tierOf,
} from './display.js'
export type {
  DisplayConfig,
  DisplayEnvOptions,
  DisplayOverrides,
  DisplaySettings,
  DisplayTier,
  LiveStatus,
  ReasoningStyle,
  ToolProgress,
} from './display.js'
export { createProgressGate } from './progress-gate.js'
export type { ProgressEvent, ProgressGate } from './progress-gate.js'
export { createConversationModeHook } from './conversation-mode-hook.js'
export type { ConversationModeHook, ConversationModeHookOptions } from './conversation-mode-hook.js'
export { deliverReply, replyWithAttachments, withSendOptions } from './deliver.js'
export type { AttachedReply, ReplyContext, ReplyText, SendOptionsOf } from './deliver.js'
export { DisplayConfigError, ReplyDeliveryError, ReplyOutputError } from './errors.js'
export type { ReplyOutputErrorCode } from './errors.js'
