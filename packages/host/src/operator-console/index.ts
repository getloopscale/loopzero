/**
 * The server side of an operator console: an in-memory log tail, a usage tally, and the admin RPC
 * methods that read them, the stored sessions, the standing approvals and the app's settings,
 * models, extensions, update, memory, login codes and approval history. The console page calls
 * them through `createAdminRpc`, so every read and write sits behind the app's control token.
 */
export {
  createLogTail,
  LOG_TAIL_MAX_LIMIT,
  type LogTail,
  type LogTailOptions,
  type LogTailPage,
} from './log-tail.js'
export {
  createUsageTally,
  type UsageGroup,
  type UsageRecord,
  type UsageSummary,
  type UsageTally,
  type UsageTotals,
} from './usage-tally.js'
export {
  type OperatorApproval,
  operatorConsoleMethods,
  type OperatorConsoleSources,
  type OperatorSession,
  type OperatorSessionThinking,
} from './methods.js'
export { type OperatorDreaming, operatorDreamingMethods } from './dreaming-methods.js'
export {
  EXTENSION_KINDS,
  type ExtensionKind,
  type ExtensionSwitches,
  ExtensionSwitchesFileError,
  openExtensionSwitches,
} from './extension-switches.js'
export {
  type OperatorApprovalDecision,
  type OperatorConfig,
  type OperatorConfigEntry,
  type OperatorExtension,
  type OperatorExtensions,
  type OperatorLoginCode,
  type OperatorMemory,
  type OperatorModels,
  type OperatorProvider,
  operatorSettingsMethods,
  type OperatorSettingsSources,
  type OperatorUpdate,
} from './settings-methods.js'
