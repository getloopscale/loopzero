import {
  type DisplayConfig,
  DisplayConfigError,
  readDisplayConfig as readDisplayEnv,
} from 'loopzero-host/reply-output'

import { LoopClawConfigError } from '../control-plane/errors.js'

/**
 * LoopClaw's display overrides (B-370): `LOOPCLAW_DISPLAY_<KEY>` for every platform and
 * `LOOPCLAW_DISPLAY_<PLATFORM>_<KEY>` for one, with KEY one of TOOL_PROGRESS (all|new|off),
 * LIVE_STATUS (full|verb|off), SHOW_REASONING (true|false). The tiers, the lookup order and the
 * parsing are `loopzero-host/reply-output`'s; a bad value throws `LoopClawConfigError` naming the
 * variable, as every other setting does.
 */
export function readLoopClawDisplayConfig(
  env: Readonly<Record<string, string | undefined>>,
): DisplayConfig {
  try {
    return readDisplayEnv(env, { prefix: 'LOOPCLAW_DISPLAY_' })
  } catch (error) {
    if (error instanceof DisplayConfigError)
      throw new LoopClawConfigError(error.message, { variable: error.variable })
    throw error
  }
}
