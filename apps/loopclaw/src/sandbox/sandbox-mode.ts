import { DockerSandbox } from 'loopzero-agents/sandbox'
import type { DockerRunner, SandboxBackend, SandboxMode } from 'loopzero-agents/sandbox'
import { assertRootlessPodman, detectSsh, PodmanSandbox, probeSshTarget, SshSandbox, validateSshTarget } from 'loopzero-agents/sandbox-backends'
import type { PodmanProbeSpawn, SshProbe, SshSpawn, SshTarget } from 'loopzero-agents/sandbox-backends'

import { LoopClawConfigError } from '../control-plane/errors.js'

/** The modes `LOOPCLAW_SANDBOX` accepts, in the order the refusal names them. */
const SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const satisfies readonly SandboxMode[]

const DEFAULT_MODE: SandboxMode = 'workspace-write'

function isSandboxMode(value: string): value is SandboxMode {
  return (SANDBOX_MODES as readonly string[]).includes(value)
}

/**
 * The shell's sandbox mode the operator chose with `LOOPCLAW_SANDBOX`: unset or blank is
 * `workspace-write`, one of the three modes is itself, anything else is refused. The value is a mode
 * name, not a secret, so the refusal quotes it.
 */
export function readSandboxMode(env: Readonly<Record<string, string | undefined>>): SandboxMode {
  const value = env.LOOPCLAW_SANDBOX?.trim() ?? ''
  if (value === '') return DEFAULT_MODE
  if (isSandboxMode(value)) return value
  throw new LoopClawConfigError(`LOOPCLAW_SANDBOX must be one of ${SANDBOX_MODES.join(', ')}; got "${value}"`, {
    variable: 'LOOPCLAW_SANDBOX',
  })
}

/** The session key of the owner's main session (`LOOPCLAW_DM_SCOPE=main`). */
export const MAIN_SESSION_KEY = 'main'

/** Which sessions `LOOPCLAW_SANDBOX` binds: every one (default), or all but the main session. */
export type SandboxSessions = 'all' | 'non-main'

/** `LOOPCLAW_SANDBOX_SESSIONS`: unset or blank is `all`, `non-main` is itself, anything else is refused. */
export function readSandboxSessions(env: Readonly<Record<string, string | undefined>>): SandboxSessions {
  const value = env.LOOPCLAW_SANDBOX_SESSIONS?.trim() ?? ''
  if (value === '' || value === 'all') return 'all'
  if (value === 'non-main') return 'non-main'
  throw new LoopClawConfigError(`LOOPCLAW_SANDBOX_SESSIONS must be one of all, non-main; got "${value}"`, {
    variable: 'LOOPCLAW_SANDBOX_SESSIONS',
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

/** Every container loopclaw makes carries `loopclaw.sandbox=1` and its session under `loopclaw.session`. */
export const SANDBOX_LABEL = 'loopclaw.sandbox'
export const SESSION_LABEL = 'loopclaw.session'

/** The values `LOOPCLAW_SANDBOX_BACKEND` accepts, in the order the refusal names them. */
export const SANDBOX_BACKENDS = ['bwrap', 'docker', 'podman', 'ssh'] as const
export type SandboxBackendName = (typeof SANDBOX_BACKENDS)[number]

/** `LOOPCLAW_SANDBOX_BACKEND`: unset or blank is `bwrap`; anything but one of `SANDBOX_BACKENDS` is refused. */
export function readSandboxBackend(env: Readonly<Record<string, string | undefined>>): SandboxBackendName {
  const value = env.LOOPCLAW_SANDBOX_BACKEND?.trim() ?? ''
  if (value === '') return 'bwrap'
  if ((SANDBOX_BACKENDS as readonly string[]).includes(value)) return value as SandboxBackendName
  throw new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND must be one of ${SANDBOX_BACKENDS.join(', ')}; got "${value}"`, {
    variable: 'LOOPCLAW_SANDBOX_BACKEND',
  })
}

/** What a test injects: the `docker` process. */
export interface DockerBackendDeps {
  readonly dockerRunner?: DockerRunner
}

/**
 * A `DockerSandbox` over `workDir` honoring `mode`. `workspace-write` mounts it read-write; `read-only`
 * mounts it read-only (`readOnlyWorkspace`). Every container carries loopclaw's labels so `sandbox list`
 * names it, and `keepLast` keeps the session's latest one after it exits and removes the earlier ones.
 * The container has no way to be unconfined, so `danger-full-access` is refused, never downgraded.
 */
export function createDockerBackend(mode: SandboxMode, workDir: string, deps: DockerBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  if (mode === 'danger-full-access') {
    throw new LoopClawConfigError(
      'LOOPCLAW_SANDBOX_BACKEND=docker cannot honor LOOPCLAW_SANDBOX=danger-full-access: a container is always confined; choose workspace-write or read-only, or LOOPCLAW_SANDBOX_BACKEND=bwrap',
      { variable: 'LOOPCLAW_SANDBOX_BACKEND' },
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

/** What a test injects: the `podman` process and the probe that detects it. */
export interface PodmanBackendDeps {
  readonly podmanRunner?: DockerRunner
  readonly podmanProbe?: PodmanProbeSpawn
}

/**
 * Refuses to start unless Podman is installed and runs rootless. The framework's typed
 * `SandboxNotAvailableError` is carried as the cause of a `LoopClawConfigError` naming the variable.
 */
export function checkPodmanAvailable(deps: PodmanBackendDeps = {}): void {
  try {
    assertRootlessPodman('podman', ...(deps.podmanProbe === undefined ? [] : [deps.podmanProbe]))
  } catch (error) {
    throw withCause(new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND=podman: ${(error as Error).message}`, { variable: 'LOOPCLAW_SANDBOX_BACKEND' }), error)
  }
}

/**
 * A `PodmanSandbox` over `workDir` honoring `mode`, with the same mounts, network, limits, labels and
 * `keepLast` as the docker backend. `danger-full-access` is refused for the same reason.
 */
export function createPodmanBackend(mode: SandboxMode, workDir: string, deps: PodmanBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  if (mode === 'danger-full-access') {
    throw new LoopClawConfigError(
      'LOOPCLAW_SANDBOX_BACKEND=podman cannot honor LOOPCLAW_SANDBOX=danger-full-access: a container is always confined; choose workspace-write or read-only, or LOOPCLAW_SANDBOX_BACKEND=bwrap',
      { variable: 'LOOPCLAW_SANDBOX_BACKEND' },
    )
  }
  return new PodmanSandbox({
    workDir,
    ...(deps.podmanRunner === undefined ? {} : { runner: deps.podmanRunner }),
    readOnlyWorkspace: mode === 'read-only',
    labels: { [SANDBOX_LABEL]: '1', [SESSION_LABEL]: session },
    keepLast: { key: session },
  })
}

/** The variables the ssh backend reads; the key is a path, never key material. */
export const SSH_VARIABLES = {
  host: 'LOOPCLAW_SANDBOX_SSH_HOST',
  user: 'LOOPCLAW_SANDBOX_SSH_USER',
  port: 'LOOPCLAW_SANDBOX_SSH_PORT',
  identityFile: 'LOOPCLAW_SANDBOX_SSH_KEY',
  remoteWorkDir: 'LOOPCLAW_SANDBOX_SSH_REMOTE_DIR',
  knownHostsFile: 'LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS',
} as const

/** What a test injects: the probe of the target and the spawn of `ssh`. */
export interface SshBackendDeps {
  readonly sshProbe?: (target: SshTarget) => SshProbe
  readonly sshSpawn?: SshSpawn
  readonly sshBin?: string
}

function requiredVariable(env: Readonly<Record<string, string | undefined>>, variable: string): string {
  const value = env[variable]?.trim() ?? ''
  if (value === '') throw new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND=ssh needs ${variable}`, { variable })
  return value
}

/**
 * The ssh target from `LOOPCLAW_SANDBOX_SSH_*`: host, user, key path and remote directory are
 * required, the port defaults to 22, and `LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS` names a known_hosts file
 * in place of the user's own. Validated by the framework; a refusal names the variable to fix.
 */
export function readSshTarget(env: Readonly<Record<string, string | undefined>>, deps: SshBackendDeps = {}): SshTarget {
  const portText = env[SSH_VARIABLES.port]?.trim() ?? ''
  if (portText !== '' && !/^\d+$/.test(portText)) {
    throw new LoopClawConfigError(`${SSH_VARIABLES.port} must be a port number; got "${portText}"`, { variable: SSH_VARIABLES.port })
  }
  const knownHostsFile = env[SSH_VARIABLES.knownHostsFile]?.trim() ?? ''
  const target: SshTarget = {
    host: requiredVariable(env, SSH_VARIABLES.host),
    user: requiredVariable(env, SSH_VARIABLES.user),
    identityFile: requiredVariable(env, SSH_VARIABLES.identityFile),
    remoteWorkDir: requiredVariable(env, SSH_VARIABLES.remoteWorkDir),
    ...(portText === '' ? {} : { port: Number(portText) }),
    ...(knownHostsFile === '' ? {} : { knownHostsFile }),
    ...(deps.sshBin === undefined ? {} : { sshBin: deps.sshBin }),
  }
  try {
    validateSshTarget(target)
  } catch (error) {
    throw withCause(new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND=ssh: ${(error as Error).message}`, { variable: variableOf(error as Error) }), error)
  }
  return target
}

/** The variable a framework validation message is about, from the field it names. */
function variableOf(error: Error): string {
  const field = (Object.keys(SSH_VARIABLES) as (keyof typeof SSH_VARIABLES)[]).find((key) => error.message.includes(` ${key} `) || error.message.includes(` ${key}=`))
  return field === undefined ? 'LOOPCLAW_SANDBOX_BACKEND' : SSH_VARIABLES[field]
}

/**
 * Refuses to start unless the `ssh` client runs and the target accepts the key, passes host key
 * checking and has the remote directory. Blocks for at most the probe's deadline, once, at start.
 */
export function checkSshAvailable(target: SshTarget, deps: SshBackendDeps = {}): void {
  if (deps.sshProbe === undefined) {
    const client = detectSsh(target.sshBin)
    if (!client.ok) throw new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND=ssh: ${client.reason}`, { variable: 'LOOPCLAW_SANDBOX_BACKEND' })
  }
  const probe = (deps.sshProbe ?? probeSshTarget)(target)
  if (!probe.ok) throw new LoopClawConfigError(`LOOPCLAW_SANDBOX_BACKEND=ssh cannot use its target: ${probe.reason}`, { variable: SSH_VARIABLES.host })
}

/**
 * An `SshSandbox` on the target, which runs every command in the remote directory. Only
 * `workspace-write` is accepted: a remote host cannot be held read-only from here, and the backend
 * never runs a command on this machine, so neither `read-only` nor `danger-full-access` means what it
 * says.
 */
export function createSshBackend(mode: SandboxMode, target: SshTarget, deps: SshBackendDeps = {}): SshSandbox {
  if (mode !== 'workspace-write') {
    throw new LoopClawConfigError(
      `LOOPCLAW_SANDBOX_BACKEND=ssh runs the shell on a remote host and cannot honor ${mode}; it needs LOOPCLAW_HOST_TOOLS=on and LOOPCLAW_SANDBOX=workspace-write`,
      { variable: 'LOOPCLAW_SANDBOX_BACKEND' },
    )
  }
  return new SshSandbox({ ...target, ...(deps.sshSpawn === undefined ? {} : { spawn: deps.sshSpawn }) })
}

function withCause<T extends Error>(error: T, cause: unknown): T {
  Object.defineProperty(error, 'cause', { value: cause, enumerable: false, writable: true, configurable: true })
  return error
}
