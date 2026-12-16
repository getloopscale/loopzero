import type { ScenarioJudge } from 'loopzero-host/qa-lab'
import { Scorers } from 'loopzero-sdk/eval'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { requireModel } from '../control-plane/settings.js'

const VARIABLE = 'LOOPCLAW_QA_JUDGE_MODEL'

/** Scores one conversation; `Scorers.judgedConversation` unless a test replaces it. */
export type ConversationScorer = typeof Scorers.judgedConversation

/**
 * The model that answers the `judge` steps of a scenario file, from `LOOPCLAW_QA_JUDGE_MODEL`. Its
 * key is found the way `LOOPCLAW_MODEL`'s is, and a missing one is refused naming both variables.
 * Unset answers `undefined`, and a file with a `judge` step is then refused before anything is sent.
 */
export function readQaJudge(
  env: Readonly<Record<string, string | undefined>>,
  scorer: ConversationScorer = Scorers.judgedConversation,
): ScenarioJudge | undefined {
  const model = env[VARIABLE]?.trim() ?? ''
  if (model === '') return undefined
  let apiKey: string
  try {
    apiKey = requireModel({ ...env, LOOPCLAW_MODEL: model }).modelKey
  } catch (error) {
    if (!(error instanceof LoopClawConfigError)) throw error
    throw new LoopClawConfigError(`${VARIABLE}: ${error.message}`, { variable: error.variable ?? VARIABLE })
  }
  return async ({ criteria, conversation }) => {
    const messages = conversation.map(({ role, text }) => ({ role, text }))
    return scorer({ criteria, model: { id: model }, apiKey }).score(
      messages.filter((message) => message.role === 'assistant').at(-1)?.text ?? '',
      undefined,
      { input: messages.find((message) => message.role === 'user')?.text ?? '', conversation: messages, toolCalls: [] },
    )
  }
}
