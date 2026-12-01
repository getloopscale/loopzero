import { createToolLoopGuard } from 'loopzero-agents/bridge'

import type { GeneralPlugin } from './general-plugin.js'

/**
 * OC-80: the framework's loop guard under LoopClaw's plugin name, next to the SDK's repeat guard
 * (`sendDefaults.doomLoop`, which blocks the fourth identical call). It blocks a tool after two failed
 * guesses with different arguments, and every tool once five calls in a row bring back only results
 * the turn already had. A fresh instance per agent: its state is per run, a new turn starts clean.
 */
export function toolLoopGuardPlugin(): GeneralPlugin {
  return { ...createToolLoopGuard(), name: 'loopclaw-tool-loop-guard' }
}
