import type { SandboxMode } from '@getloopscale/loopzero-agents/sandbox'

import { LoopBotConfigError } from '../control-plane/errors.js'

/** The modes `LOOPBOT_SANDBOX` accepts, in the order the refusal names them. */
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const satisfies readonly SandboxMode[]

const DEFAULT_MODE: SandboxMode = 'workspace-write'

function isSandboxMode(value: string): value is SandboxMode {
  return (SANDBOX_MODES as readonly string[]).includes(value)
}

/**
 * The shell's sandbox mode the operator chose with `LOOPBOT_SANDBOX`: unset or blank is
 * `workspace-write`, one of the three modes is itself, anything else is refused. The value is a mode
 * name, not a secret, so the refusal quotes it.
 */
export function readSandboxMode(env: Readonly<Record<string, string | undefined>>): SandboxMode {
  const value = env.LOOPBOT_SANDBOX?.trim() ?? ''
  if (value === '') return DEFAULT_MODE
  if (isSandboxMode(value)) return value
  throw new LoopBotConfigError(`LOOPBOT_SANDBOX must be one of ${SANDBOX_MODES.join(', ')}; got "${value}"`, {
    variable: 'LOOPBOT_SANDBOX',
  })
}
