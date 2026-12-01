import type { SshTarget } from 'loopzero-agents/sandbox-backends'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { readSshTarget, SSH_VARIABLES, type SshBackendDeps } from '../sandbox/sandbox-mode.js'

type Env = Readonly<Record<string, string | undefined>>

/** The variables that put a delegated `cloud` task on a remote host (OC-83), one per ssh target field. */
export const CLOUD_SSH_VARIABLES = {
  host: 'LOOPCLAW_CLOUD_SSH_HOST',
  user: 'LOOPCLAW_CLOUD_SSH_USER',
  port: 'LOOPCLAW_CLOUD_SSH_PORT',
  identityFile: 'LOOPCLAW_CLOUD_SSH_KEY',
  remoteWorkDir: 'LOOPCLAW_CLOUD_SSH_REMOTE_DIR',
  knownHostsFile: 'LOOPCLAW_CLOUD_SSH_KNOWN_HOSTS',
} as const

/**
 * The ssh host a delegated `cloud` task's checkout goes to, or undefined when
 * `LOOPCLAW_CLOUD_SSH_HOST` is unset (the checkout is then a local clone). The fields and their
 * checks are the ssh sandbox's (`LOOPCLAW_SANDBOX_SSH_*`); `LOOPCLAW_CLOUD_SSH_REMOTE_DIR` is the
 * directory each task's checkout is made under. A bad value refuses the start.
 */
export function readCloudSshTarget(env: Env, deps: SshBackendDeps = {}): SshTarget | undefined {
  if ((env[CLOUD_SSH_VARIABLES.host] ?? '').trim() === '') return undefined
  const mapped: Record<string, string | undefined> = {}
  for (const field of Object.keys(CLOUD_SSH_VARIABLES) as (keyof typeof CLOUD_SSH_VARIABLES)[]) {
    mapped[SSH_VARIABLES[field]] = env[CLOUD_SSH_VARIABLES[field]]
  }
  try {
    return readSshTarget(mapped, deps)
  } catch (error) {
    if (!(error instanceof LoopClawConfigError)) throw error
    // The sandbox's message names its own variables; name the cloud ones the operator set.
    const rename = (text: string) => text.replaceAll('LOOPCLAW_SANDBOX_SSH_', 'LOOPCLAW_CLOUD_SSH_').replace('LOOPCLAW_SANDBOX_BACKEND=ssh', 'LOOPCLAW_CLOUD_SSH_HOST')
    const renamed = new LoopClawConfigError(rename(error.message), { variable: rename(error.variable ?? CLOUD_SSH_VARIABLES.host) })
    throw Object.assign(renamed, { cause: error })
  }
}
