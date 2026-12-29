/** `loopzero-board`: cards that agents work on, phase by phase. */
export {
  type Board,
  type BoardOptions,
  defineBoard,
  type Outcome,
  type Phase,
  type PhaseOptions,
  type PhaseRunner,
  type PhaseWork,
} from './board.js'
export type { Card, CardDetails, CardMove, CardResult, CardState, NewCard } from './card.js'
export {
  type BoardEngine,
  type BoardEngineOptions,
  type CardWork,
  createBoardEngine,
  type MoveRequest,
  workKey,
} from './engine.js'
export { CardNotFoundError, MoveRejectedError } from './errors.js'
export {
  createIntake,
  type GitHubItem,
  type GitHubPayload,
  githubSource,
  type IntakeDelivery,
  type IntakeEvent,
  type IntakeOptions,
  type IntakeRoute,
  intakeRoute,
  type IntakeSource,
} from './intake.js'
export { type BoardStore, createInMemoryBoardStore } from './store.js'
