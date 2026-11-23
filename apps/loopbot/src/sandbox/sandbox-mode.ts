import { DockerSandbox } from '@getloopscale/loopzero-agents/sandbox'
import type { DockerRunner, SandboxBackend, SandboxMode } from '@getloopscale/loopzero-agents/sandbox'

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

/** The session key of the owner's main session (`LOOPBOT_DM_SCOPE=main`). */
export const MAIN_SESSION_KEY = 'main'

/** Which sessions `LOOPBOT_SANDBOX` binds: every one (default), or all but the main session. */
export type SandboxSessions = 'all' | 'non-main'

/** `LOOPBOT_SANDBOX_SESSIONS`: unset or blank is `all`, `non-main` is itself, anything else is refused. */
export function readSandboxSessions(env: Readonly<Record<string, string | undefined>>): SandboxSessions {
  const value = env.LOOPBOT_SANDBOX_SESSIONS?.trim() ?? ''
  if (value === '' || value === 'all') return 'all'
  if (value === 'non-main') return 'non-main'
  throw new LoopBotConfigError(`LOOPBOT_SANDBOX_SESSIONS must be one of all, non-main; got "${value}"`, {
    variable: 'LOOPBOT_SANDBOX_SESSIONS',
  })
}

/**
 * The sandbox mode of one session. Under `all` every session runs the chosen mode. Under `non-main`
 * the main session runs it and any other session runs `workspace-write`, or `read-only` when that
 * is what was chosen: a session is never given more than the operator's mode allows.
 */
export function sandboxModeForSession(chosen: SandboxMode, sessions: SandboxSessions, sessionKey: string): SandboxMode {
  if (sessions === 'all' || sessionKey === MAIN_SESSION_KEY) return chosen
  return chosen === 'read-only' ? 'read-only' : 'workspace-write'
}

/** Every container loopbot makes carries `loopbot.sandbox=1` and its session under `loopbot.session`. */
export const SANDBOX_LABEL = 'loopbot.sandbox'
export const SESSION_LABEL = 'loopbot.session'

/** The values `LOOPBOT_SANDBOX_BACKEND` accepts, in the order the refusal names them. */
export const SANDBOX_BACKENDS = ['bwrap', 'docker'] as const
export type SandboxBackendName = (typeof SANDBOX_BACKENDS)[number]

/** `LOOPBOT_SANDBOX_BACKEND`: unset or blank is `bwrap`; anything but `bwrap` or `docker` is refused. */
export function readSandboxBackend(env: Readonly<Record<string, string | undefined>>): SandboxBackendName {
  const value = env.LOOPBOT_SANDBOX_BACKEND?.trim() ?? ''
  if (value === '') return 'bwrap'
  if ((SANDBOX_BACKENDS as readonly string[]).includes(value)) return value as SandboxBackendName
  throw new LoopBotConfigError(`LOOPBOT_SANDBOX_BACKEND must be one of ${SANDBOX_BACKENDS.join(', ')}; got "${value}"`, {
    variable: 'LOOPBOT_SANDBOX_BACKEND',
  })
}

/** What a test injects: the `docker` process. */
export interface DockerBackendDeps {
  readonly dockerRunner?: DockerRunner
}

/**
 * A `DockerSandbox` over `workDir` honoring `mode`. `workspace-write` mounts it read-write; `read-only`
 * mounts it read-only (`readOnlyWorkspace`). Every container carries loopbot's labels so `sandbox list`
 * names it, and `keepLast` keeps the session's latest one after it exits and removes the earlier ones.
 * The container has no way to be unconfined, so `danger-full-access` is refused, never downgraded.
 */
export function createDockerBackend(mode: SandboxMode, workDir: string, deps: DockerBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  if (mode === 'danger-full-access') {
    throw new LoopBotConfigError(
      'LOOPBOT_SANDBOX_BACKEND=docker cannot honor LOOPBOT_SANDBOX=danger-full-access: a container is always confined; choose workspace-write or read-only, or LOOPBOT_SANDBOX_BACKEND=bwrap',
      { variable: 'LOOPBOT_SANDBOX_BACKEND' },
    )
  }
  return new DockerSandbox({
    workDir,
    ...(deps.dockerRunner === undefined ? {} : { runner: deps.dockerRunner }),
    readOnlyWorkspace: mode === 'read-only',
    labels: { [SANDBOX_LABEL]: '1', [SESSION_LABEL]: session },
    keepLast: { key: session },
  })
}
