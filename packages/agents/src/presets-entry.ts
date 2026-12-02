/**
 * `loopzero-agents/presets` — capability presets that assemble a whole kind of agent.
 *
 * A subpath rather than a member of the root barrel. `codingAgentPreset` and its gates came to about
 * 4 600 bytes of `dist/index.js`, which put the root bundle at 46 168 bytes against its 42 000-byte cap
 * (ADR 0033). It was never published from the root, and an agent that is not a coding agent does not pay
 * for it there.
 */
export {
  codingAgentPreset,
  codingAgentTools,
  type CodingAgentPresetOptions,
  type CodingAgentTools,
} from './capability/coding-agent-preset.js'
export {
  assistantAgentPreset,
  assistantAgentTools,
  assistantWorkerTools,
  type AssistantAgentPresetOptions,
  type AssistantAgentProfile,
  type AssistantAgentTools,
} from './capability/assistant-agent-preset.js'
export {
  changedPathsOf,
  type ChangedPathsOptions,
  type ChangedPathsTool,
} from './capability/changed-paths.js'
export { turnDiff, type GitRun, type TurnDiffOptions } from './capability/turn-diff.js'
/** Reasoning levels: parse a configured level and put it on a model selection the way the SDK reads it. */
export {
  readThinkingLevel,
  THINKING_LEVELS,
  ThinkingLevelError,
  withThinkingParam,
  type ThinkingLevel,
} from './capability/thinking-level.js'
/** The type `withThinkingParam` takes and returns, so a consumer names it from here. */
export type { ModelSelection } from 'loopzero-sdk'
