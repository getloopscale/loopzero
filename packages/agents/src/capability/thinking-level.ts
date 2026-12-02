import type { ModelSelection } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import { buildModelSelection, withoutReasoningEffort } from '../bridge/model-selection.js'

/** The reasoning levels a model selection can ask for, from none to the most. */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

/** A configured thinking level is none of {@link THINKING_LEVELS}. Names the variable, not the value. */
export class ThinkingLevelError extends LoopZeroAgentError {
  override readonly name = 'ThinkingLevelError'

  constructor(readonly variable: string) {
    super(`${variable} must be one of ${THINKING_LEVELS.join(', ')}`)
  }
}

/**
 * The level `value` names, case and surrounding space ignored; unset or blank is `undefined`.
 *
 * @throws ThinkingLevelError naming `variable` for anything else.
 */
export function readThinkingLevel(
  value: string | undefined,
  variable: string,
): ThinkingLevel | undefined {
  const trimmed = value?.trim().toLowerCase()
  if (trimmed === undefined || trimmed === '') return undefined
  if ((THINKING_LEVELS as readonly string[]).includes(trimmed)) return trimmed as ThinkingLevel
  throw new ThinkingLevelError(variable)
}

/**
 * The model selection with the thinking level on it. The SDK reads a reasoning effort only from
 * `model.params`, so the level rides there as the `thinking` param, replacing one already set. `off`
 * and an unset level return the model unchanged, which is how the SDK is asked for no reasoning.
 */
// eslint-disable-next-line sonarjs/function-return-type -- an unchanged model is handed back as given: a string id stays a string
export function withThinkingParam(
  model: string | ModelSelection,
  thinking: ThinkingLevel | undefined,
): string | ModelSelection {
  if (thinking === undefined || thinking === 'off') return model
  const selection: ModelSelection = typeof model === 'string' ? { id: model } : model
  // The bridge's model-selection module owns the param key; an earlier level is dropped first so the
  // selection carries one.
  return buildModelSelection(withoutReasoningEffort(selection), thinking)
}
