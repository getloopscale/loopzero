/** `loopzero-team`: a team of bots whose gates the owner, a bot or the autopilot decides. */
export { TeamError, type TeamErrorCode } from './errors.js'
export {
  type AskBot,
  type AskContext,
  createTeamRuntime,
  type GateDecision,
  type GateRequest,
  type OwnerAnswer,
  type TeamRuntime,
  type TeamRuntimeOptions,
} from './runtime.js'
export {
  createInMemoryTeamStore,
  type DecidedBy,
  type GateRecord,
  type GateSubject,
  type OwnerRequest,
  type RecordedDecision,
  type TeamStore,
} from './store.js'
export {
  type BotSpec,
  defineTeam,
  type GatePolicy,
  type GateSchemas,
  type GateSpec,
  type Team,
  type TeamOptions,
} from './team.js'
