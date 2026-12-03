/**
 * Session capabilities of an assistant app, after OpenClaw's session tools: create an independent
 * session in a chat (`sessions_create`), snooze a session until it comes back by itself, move a
 * session into a registered project, and keep a progress card shown as one chat message that is
 * edited while a turn runs. Each takes the app's own pieces (its sessions, a delivery port, a file,
 * an edit-capable adapter) and owns no chat platform.
 */
export { SessionError, SessionStateFileError } from './session-error.js'
export type { SessionErrorCode } from './session-error.js'
export { describeChat, sameChat } from './session-chat.js'
export type { SessionChat } from './session-chat.js'
export { createSessionLauncher } from './session-launcher.js'
export type {
  CreatedSession,
  CreateSessionRequest,
  OpenedSession,
  SessionLauncher,
  SessionLauncherOptions,
} from './session-launcher.js'
export { openSessionSnoozes, readSnoozeTime, snoozeReminderText } from './session-snoozes.js'
export type {
  SessionSnooze,
  SessionSnoozes,
  SessionSnoozesOptions,
  SnoozeDeliveryResult,
  SnoozeTimers,
} from './session-snoozes.js'
export { MAX_SESSION_TITLE_LENGTH, openSessionLabels } from './session-labels.js'
export type { SessionLabel, SessionLabelChange, SessionLabels } from './session-labels.js'
export { openSessionProjects } from './session-projects.js'
export type {
  GitRunner,
  ProjectDefinition,
  RegisteredProject,
  SessionProjectBinding,
  SessionProjects,
  SessionProjectsOptions,
} from './session-projects.js'
export {
  MAX_PROGRESS_NOTE_BYTES,
  MAX_PROGRESS_STEP_BYTES,
  MAX_PROGRESS_STEPS,
  openProgressCards,
  readProgressCardInput,
  stripHiddenCharacters,
} from './progress-card.js'
export type {
  ProgressCard,
  ProgressCardInput,
  ProgressCards,
  ProgressStep,
  ProgressStepStatus,
} from './progress-card.js'
export {
  createProgressDraft,
  readableNote,
  renderProgressDraft,
  shortenMiddle,
} from './progress-draft.js'
export type {
  DraftSendResult,
  DraftTimers,
  ProgressDraft,
  ProgressDraftLimits,
  ProgressDraftOptions,
  ProgressDraftState,
  ProgressToolRow,
} from './progress-draft.js'
export {
  progressCardTool,
  sessionProjectTool,
  sessionsCreateTool,
  sessionSnoozeTool,
} from './session-tools.js'
export type {
  ProgressCardToolOptions,
  SessionProjectToolOptions,
  SessionsCreateToolOptions,
  SessionSnoozeToolOptions,
  ToolSession,
  ToolSessionResolver,
} from './session-tools.js'
