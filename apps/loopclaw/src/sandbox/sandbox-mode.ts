import type { DockerRunner, SandboxBackend, SandboxMode } from 'loopzero-agents/sandbox'
import {
  assertSandboxBackendReachable,
  buildSandboxBackendFor,
  narrowSandboxModeForSession,
  parseSandboxBackendKind,
  parseSandboxModeSetting,
  parseSessionSandboxScope,
  readSshTargetSettings,
  SANDBOX_BACKEND_KINDS,
  SandboxPostureError,
} from 'loopzero-agents/sandbox-backends'
import type { PodmanProbeSpawn, SandboxBackendKind, SandboxSettingNames, SessionSandboxScope, SshProbe, SshSpawn, SshTarget } from 'loopzero-agents/sandbox-backends'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** The variables the ssh backend reads; the key is a path, never key material. */
export const SSH_VARIABLES = {
  host: 'LOOPCLAW_SANDBOX_SSH_HOST',
  user: 'LOOPCLAW_SANDBOX_SSH_USER',
  port: 'LOOPCLAW_SANDBOX_SSH_PORT',
  identityFile: 'LOOPCLAW_SANDBOX_SSH_KEY',
  remoteWorkDir: 'LOOPCLAW_SANDBOX_SSH_REMOTE_DIR',
  knownHostsFile: 'LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS',
} as const

/** The variables the framework's sandbox posture names in its refusals. */
export const SANDBOX_SETTING_NAMES: SandboxSettingNames = {
  mode: 'LOOPCLAW_SANDBOX',
  sessions: 'LOOPCLAW_SANDBOX_SESSIONS',
  backend: 'LOOPCLAW_SANDBOX_BACKEND',
  hostTools: 'LOOPCLAW_HOST_TOOLS',
  ssh: SSH_VARIABLES,
}

/**
 * Runs `decide` and turns the framework's `SandboxPostureError` into a `LoopClawConfigError` with the
 * same message, naming the same variable, and keeping the framework error's cause when it has one.
 */
export function withLoopClawSandboxRefusals<T>(decide: () => T): T {
  try {
    return decide()
  } catch (error) {
    if (!(error instanceof SandboxPostureError)) throw error
    const refusal = new LoopClawConfigError(error.message, { variable: error.setting })
    if (Object.hasOwn(error, 'cause')) Object.defineProperty(refusal, 'cause', { value: error.cause, enumerable: false, writable: true, configurable: true })
    throw refusal
  }
}

/**
 * The shell's sandbox mode the operator chose with `LOOPCLAW_SANDBOX`: unset or blank is
 * `workspace-write`, one of the three modes is itself, anything else is refused. The value is a mode
 * name, not a secret, so the refusal quotes it.
 */
export function readSandboxMode(env: Env): SandboxMode {
  return withLoopClawSandboxRefusals(() => parseSandboxModeSetting(env.LOOPCLAW_SANDBOX, { setting: SANDBOX_SETTING_NAMES.mode, fallback: 'workspace-write' }))
}

/** The session key of the owner's main session (`LOOPCLAW_DM_SCOPE=main`). */
export const MAIN_SESSION_KEY = 'main'

/** Which sessions `LOOPCLAW_SANDBOX` binds: every one (default), or all but the main session. */
export type SandboxSessions = SessionSandboxScope

/** `LOOPCLAW_SANDBOX_SESSIONS`: unset or blank is `all`, `non-main` is itself, anything else is refused. */
export function readSandboxSessions(env: Env): SandboxSessions {
  return withLoopClawSandboxRefusals(() => parseSessionSandboxScope(env.LOOPCLAW_SANDBOX_SESSIONS, SANDBOX_SETTING_NAMES.sessions))
}

/** The sandbox mode of one session; a non-main session is never given more than the chosen mode allows. */
export function sandboxModeForSession(chosen: SandboxMode, sessions: SandboxSessions, sessionKey: string): SandboxMode {
  return narrowSandboxModeForSession(chosen, sessions, sessionKey, MAIN_SESSION_KEY)
}

/** Every container loopclaw makes carries `loopclaw.sandbox=1` and its session under `loopclaw.session`. */
export const SANDBOX_LABEL = 'loopclaw.sandbox'
export const SESSION_LABEL = 'loopclaw.session'

/** The values `LOOPCLAW_SANDBOX_BACKEND` accepts, in the order the refusal names them. */
export const SANDBOX_BACKENDS = SANDBOX_BACKEND_KINDS
export type SandboxBackendName = SandboxBackendKind

/** `LOOPCLAW_SANDBOX_BACKEND`: unset or blank is `bwrap`; anything but one of `SANDBOX_BACKENDS` is refused. */
export function readSandboxBackend(env: Env): SandboxBackendName {
  return withLoopClawSandboxRefusals(() => parseSandboxBackendKind(env.LOOPCLAW_SANDBOX_BACKEND, SANDBOX_SETTING_NAMES.backend))
}

/** What a test injects: the `docker` process. */
export interface DockerBackendDeps {
  readonly dockerRunner?: DockerRunner
}

function containerOptions(session: string): { readonly containerLabels: Record<string, string>; readonly keepLastKey: string } {
  return { containerLabels: { [SANDBOX_LABEL]: '1', [SESSION_LABEL]: session }, keepLastKey: session }
}

/**
 * A `DockerSandbox` over `workDir` honoring `mode`, labelled with loopclaw's labels so `sandbox list`
 * names it, keeping the session's latest container. `danger-full-access` is refused, never downgraded.
 */
export function createDockerBackend(mode: SandboxMode, workDir: string, deps: DockerBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('docker', mode, workDir, {
      names: SANDBOX_SETTING_NAMES,
      ...containerOptions(session),
      ...(deps.dockerRunner === undefined ? {} : { dockerRunner: deps.dockerRunner }),
    }),
  )
}

/** What a test injects: the `podman` process and the probe that detects it. */
export interface PodmanBackendDeps {
  readonly podmanRunner?: DockerRunner
  readonly podmanProbe?: PodmanProbeSpawn
}

/** Refuses to start unless Podman is installed and runs rootless; the framework's typed error is the cause. */
export function checkPodmanAvailable(deps: PodmanBackendDeps = {}): void {
  withLoopClawSandboxRefusals(() =>
    assertSandboxBackendReachable('podman', {
      names: SANDBOX_SETTING_NAMES,
      ...(deps.podmanProbe === undefined ? {} : { podmanProbe: deps.podmanProbe }),
    }),
  )
}

/** A `PodmanSandbox` with the same mounts, network, limits, labels and `keepLast` as the docker backend. */
export function createPodmanBackend(mode: SandboxMode, workDir: string, deps: PodmanBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('podman', mode, workDir, {
      names: SANDBOX_SETTING_NAMES,
      ...containerOptions(session),
      ...(deps.podmanRunner === undefined ? {} : { podmanRunner: deps.podmanRunner }),
    }),
  )
}

/** What a test injects: the probe of the target and the spawn of `ssh`. */
export interface SshBackendDeps {
  readonly sshProbe?: (target: SshTarget) => SshProbe
  readonly sshSpawn?: SshSpawn
  readonly sshBin?: string
}

/** The ssh target from `LOOPCLAW_SANDBOX_SSH_*`, validated by the framework; a refusal names the variable to fix. */
export function readSshTarget(env: Env, deps: SshBackendDeps = {}): SshTarget {
  return withLoopClawSandboxRefusals(() => readSshTargetSettings(env, SANDBOX_SETTING_NAMES, deps.sshBin === undefined ? {} : { sshBin: deps.sshBin }))
}

/** Refuses to start unless the `ssh` client runs and the target accepts the key, passes host key checking and has the remote directory. */
export function checkSshAvailable(target: SshTarget, deps: SshBackendDeps = {}): void {
  withLoopClawSandboxRefusals(() =>
    assertSandboxBackendReachable('ssh', {
      names: SANDBOX_SETTING_NAMES,
      sshTarget: target,
      ...(deps.sshProbe === undefined ? {} : { sshProbe: deps.sshProbe }),
    }),
  )
}

/** An `SshSandbox` on the target; only `workspace-write` is accepted. */
export function createSshBackend(mode: SandboxMode, target: SshTarget, deps: SshBackendDeps = {}): SandboxBackend {
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('ssh', mode, '', {
      names: SANDBOX_SETTING_NAMES,
      sshTarget: target,
      ...(deps.sshSpawn === undefined ? {} : { sshSpawn: deps.sshSpawn }),
    }),
  )
}
