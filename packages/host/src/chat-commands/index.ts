/**
 * Capabilities behind the chat commands of an assistant app: fork a conversation, ask a side
 * question about it, hand it over as text or as an HTML file, run a prompt on an interval in a
 * chat, keep a runtime allowlist, keep the spoken replies settings per chat, and switch a session
 * to a second model. Each takes the app's own pieces (a session's transcript location, a
 * scheduler, a file) and owns no chat platform or command parsing of its own beyond the arguments
 * of `/loop` and `/tts`.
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
  parseLoopCommand,
  parseRecurringInterval,
  RecurringPromptError,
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
} from './recurring-prompts.js'
export { openRuntimeAllowlist, RuntimeAllowlistError } from './runtime-allowlist.js'
export type { RuntimeAllowlist } from './runtime-allowlist.js'
export { createSessionModelSwitch } from './model-switch.js'
export type { SessionModelSwitch } from './model-switch.js'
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
export {
  openSpokenReplies,
  parseTtsCommand,
  SpokenRepliesError,
  TTS_USAGE,
} from './spoken-replies.js'
export type {
  ChatSpeechOverride,
  SpokenModeSource,
  SpokenReplies,
  SpokenRepliesOptions,
  SpokenReplyMode,
  TtsCommand,
} from './spoken-replies.js'
