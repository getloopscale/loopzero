/**
 * Capabilities behind the chat commands of an assistant app: fork a conversation, ask a side
 * question about it, hand it over as text, as an HTML file with its system prompt and tools, or as
 * a trajectory bundle (a manifest and JSONL events), run a prompt on an interval in a chat, keep a runtime allowlist per scope
 * (direct messages, groups) and read `/allowlist`'s grammar, keep the spoken replies settings per chat, and switch a session
 * to a second model. Each takes the app's own pieces (a session's transcript location, a
 * scheduler, a file) and owns no chat platform or command parsing of its own beyond the arguments
 * of `/loop`, `/tts` and `/allowlist`.
 */
export {
  ConversationError,
  forkConversation,
  readConversation,
  transcriptFileOf,
  whenTranscriptWritten,
} from './session-transcript.js'
export type {
  ConversationWriteOptions,
  ForkedConversation,
  ReadConversationOptions,
  SendLock,
  TranscriptLocation,
} from './session-transcript.js'
export type { ConversationMessage } from './transcript-times.js'
export { conversationText } from './conversation-text.js'
export type {
  ConversationLabels,
  ConversationText,
  ConversationTextOptions,
} from './conversation-text.js'
export { askSideQuestion, SideQuestionError, sideQuestionPrompt } from './side-question.js'
export type { SideQuestionOptions } from './side-question.js'
export {
  createChatLoops,
  LOOP_USAGE,
  MAX_LOOP_INTERVAL_MS,
  MIN_LOOP_INTERVAL_MS,
  parseLoopCommand,
  parseRecurringInterval,
  RecurringPromptError,
  SELF_PACED_LOOP_DEFAULTS,
} from './recurring-prompts.js'
export type {
  ChatLoop,
  ChatLoops,
  ChatLoopsOptions,
  ChatTarget,
  LoopCommand,
  RecurringInterval,
  RecurringPromptJob,
  RecurringPromptScheduler,
  SelfPacedLoopSettings,
} from './recurring-prompts.js'
export {
  ALLOWLIST_SCOPES,
  openRuntimeAllowlist,
  RuntimeAllowlistError,
} from './runtime-allowlist.js'
export type { AllowlistScope, RuntimeAllowlist } from './runtime-allowlist.js'
export {
  ALLOWLIST_USAGE,
  allowlistAccountOf,
  AllowlistCommandError,
  allowlistSenderOf,
  parseAllowlistCommand,
} from './allowlist-command.js'
export type {
  AllowlistCommand,
  AllowlistCommandErrorCode,
  AllowlistListScope,
  AllowlistTarget,
  AllowlistSender,
  AllowlistSenderOptions,
} from './allowlist-command.js'
export { createSenderNames, SenderNamesError, senderNamesHook } from './sender-names.js'
export type { SenderNames, SenderNamesOptions } from './sender-names.js'
export { platformUserLookupOf, resolveSenderNames } from './sender-lookup.js'
export type {
  PlatformUserLookup,
  ResolvedSenderNames,
  ResolveSenderNamesOptions,
} from './sender-lookup.js'
export { createSessionModelSwitch } from './model-switch.js'
export type { SessionModelSwitch, SessionModelSwitchTarget } from './model-switch.js'
export {
  ConversationExportError,
  conversationHtml,
  exportConversationHtml,
} from './conversation-export.js'
export type {
  ConversationHtmlOptions,
  ExportConversationOptions,
  ExportedConversation,
} from './conversation-export.js'
export { conversationContextOf } from './conversation-context.js'
export type { ConversationContext, ConversationTool } from './conversation-context.js'
export {
  conversationTrajectory,
  exportConversationTrajectory,
  TRAJECTORY_SCHEMA,
  trajectoryJsonl,
} from './conversation-trajectory.js'
export type {
  ConversationTrajectoryOptions,
  ExportedTrajectory,
  ExportTrajectoryOptions,
  TrajectoryBundleFile,
  TrajectoryEvent,
  TrajectoryManifest,
  TrajectoryWarning,
} from './conversation-trajectory.js'
export {
  openSpokenReplies,
  parseTtsCommand,
  SpokenRepliesError,
  TTS_USAGE,
} from './spoken-replies.js'
export type {
  ChatSpeechOverride,
  SpokenModeSource,
  SpeechPreferences,
  SpokenReplies,
  SpokenRepliesOptions,
  SpokenReplyMode,
  TtsCommand,
} from './spoken-replies.js'
export {
  DEFAULT_SPEECH_LIMIT,
  fitSpeechText,
  parseSpeechPersonas,
  planSpeech,
  SPEECH_LIMIT_RANGE,
  SpeechPlanError,
  speechSummaryPrompt,
} from './speech-plan.js'
export type {
  FitSpeechOptions,
  FittedSpeech,
  SpeechAttemptPlan,
  SpeechPersona,
  SpeechPersonaBinding,
  SpeechPersonaFallback,
  SpeechPlanOptions,
} from './speech-plan.js'
