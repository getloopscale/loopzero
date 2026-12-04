/**
 * `loopzero-agents/dreaming`: background memory consolidation, after OpenClaw's dreaming. On a
 * schedule or on demand, a run reads the owner's recent conversations, asks the model once for
 * durable memories with the excerpts that back them, saves only those that pass the gates, and
 * writes a Dream Diary entry. Runs are reported, kept, previewable and undoable.
 * A subpath, not the root: it is opt-in, and every run that finds new material is a model call.
 */
export {
  answerDreamingCommand,
  describeDreamingStatus,
  describeDreamRunBrief,
  DREAMING_COMMAND_USAGE,
  DREAMING_OWNER_ONLY,
} from './dreaming/command.js'
export { createDreaming } from './dreaming/dreaming.js'
export type {
  Dreaming,
  DreamingMemory,
  DreamingModel,
  DreamingModelAnswer,
  DreamingOptions,
  DreamingStatus,
  DreamMemoryEntry,
  DreamRunOptions,
  DreamUndoResult,
} from './dreaming/dreaming.js'
export { DREAM_DIARY_FILE, FALLBACK_DIARY_TEXT } from './dreaming/diary.js'
export type { DreamDiaryEntry } from './dreaming/diary.js'
export { DreamingError } from './dreaming/errors.js'
export type { DreamingErrorCode } from './dreaming/errors.js'
export { DREAM_REDACTION, redactDreamText } from './dreaming/redact.js'
export type {
  DreamCandidate,
  DreamExclusions,
  DreamRejection,
  DreamTheme,
} from './dreaming/phases.js'
export type {
  DreamPromotion,
  DreamRunReport,
  DreamStatus,
  DreamTrigger,
} from './dreaming/report.js'
export { jsonlTurnSource } from './dreaming/traces.js'
export type {
  DreamingSource,
  DreamRowClass,
  DreamTrace,
  DreamTraceOrigin,
  DreamTurnRow,
  JsonlTurnSourceOptions,
} from './dreaming/traces.js'
/**
 * The SDK types a run report carries (`DreamRunReport.usage` / `.cost`), re-exported so a consumer
 * names them from this entry instead of importing `loopzero-sdk` directly.
 */
export type { CostBreakdown, TokenUsage } from 'loopzero-sdk'
