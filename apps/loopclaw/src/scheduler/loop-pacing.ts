import { IntervalScheduleError, parseScheduleDuration } from 'loopzero-agents/tools'
import { type SelfPacedLoopSettings, SELF_PACED_LOOP_DEFAULTS } from 'loopzero-host/chat-commands'

import { LoopClawConfigError } from '../control-plane/errors.js'

const VARIABLE = 'LOOPCLAW_LOOP_PACING_MIN'

/**
 * `LOOPCLAW_LOOP_PACING_MIN`: the shortest delay a self-paced `/loop` may pick, and its wait before
 * the first run, as a duration from `1s` up to the one-hour maximum (`10s`, `2m`). Unset keeps
 * OpenClaw's one minute. It exists so a live check sees two self-paced runs without waiting
 * minutes; a value that is not such a duration refuses the start.
 */
export function readLoopPacing(
  env: Readonly<Record<string, string | undefined>>,
): Partial<SelfPacedLoopSettings> | undefined {
  const text = env[VARIABLE]?.trim()
  if (text === undefined || text === '') return undefined
  let minMs: number
  try {
    minMs = parseScheduleDuration(text)
  } catch (error) {
    if (!(error instanceof IntervalScheduleError)) throw error
    throw new LoopClawConfigError(`${VARIABLE}: ${error.message}`, { variable: VARIABLE })
  }
  if (minMs % 1000 !== 0 || minMs > SELF_PACED_LOOP_DEFAULTS.maxMs) {
    throw new LoopClawConfigError(
      `${VARIABLE} must be a whole number of seconds up to 1h, got ${text}`,
      { variable: VARIABLE },
    )
  }
  return { minMs }
}
