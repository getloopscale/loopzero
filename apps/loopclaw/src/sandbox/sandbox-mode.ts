import { createHash } from 'node:crypto'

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
  validateCrabboxConfig,
  validateOpenShellConfig,
} from 'loopzero-agents/sandbox-backends'
import type { CrabboxProbe, CrabboxTarget, MxcProbe, OpenShellProbe, OpenShellTarget } from 'loopzero-agents/sandbox-backends'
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

/**
 * Whether the backend runs the shell on another machine (`ssh`, `openshell`, `crabbox`): the local
 * tool root's files and repository are not what that shell sees.
 */
export function runsShellRemotely(backend: SandboxBackendName): boolean {
  return backend === 'ssh' || backend === 'openshell' || backend === 'crabbox'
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

/** The variables `LOOPCLAW_SANDBOX_BACKEND=openshell` reads; none is a secret. */
export const OPENSHELL_VARIABLES = {
  bin: 'LOOPCLAW_SANDBOX_OPENSHELL_BIN',
  gateway: 'LOOPCLAW_SANDBOX_OPENSHELL_GATEWAY',
  gatewayEndpoint: 'LOOPCLAW_SANDBOX_OPENSHELL_GATEWAY_ENDPOINT',
  workspace: 'LOOPCLAW_SANDBOX_OPENSHELL_WORKSPACE',
  from: 'LOOPCLAW_SANDBOX_OPENSHELL_FROM',
  policy: 'LOOPCLAW_SANDBOX_OPENSHELL_POLICY',
  providers: 'LOOPCLAW_SANDBOX_OPENSHELL_PROVIDERS',
  remoteDir: 'LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR',
  name: 'LOOPCLAW_SANDBOX_OPENSHELL_NAME',
  mode: 'LOOPCLAW_SANDBOX_OPENSHELL_MODE',
} as const

/** How the OpenShell sandbox holds the workspace, as OpenClaw names its two modes. */
export type OpenShellWorkspaceMode = 'mirror' | 'remote'

/**
 * `LOOPCLAW_SANDBOX_OPENSHELL_MODE`: `mirror` (the default, as in OpenClaw) keeps the tool root as
 * the source of truth, copied in before and back after each command; `remote` seeds the sandbox once
 * and works on the remote copy. Anything else is refused.
 */
export function readOpenShellMode(env: Env): OpenShellWorkspaceMode {
  const value = setting(env, OPENSHELL_VARIABLES.mode) ?? 'mirror'
  if (value !== 'mirror' && value !== 'remote') {
    throw new LoopClawConfigError(`${OPENSHELL_VARIABLES.mode} must be mirror or remote; got "${value}"`, { variable: OPENSHELL_VARIABLES.mode })
  }
  return value
}

/** True when `LOOPCLAW_SANDBOX_OPENSHELL_NAME` fixes one sandbox name for every session and project. */
export function openShellNameIsFixed(env: Env): boolean {
  return setting(env, OPENSHELL_VARIABLES.name) !== undefined
}

/** The variables `LOOPCLAW_SANDBOX_BACKEND=crabbox` reads; provider credentials stay in Crabbox's own configuration. */
export const CRABBOX_VARIABLES = {
  bin: 'LOOPCLAW_SANDBOX_CRABBOX_BIN',
  provider: 'LOOPCLAW_SANDBOX_CRABBOX_PROVIDER',
  machineClass: 'LOOPCLAW_SANDBOX_CRABBOX_CLASS',
  ttl: 'LOOPCLAW_SANDBOX_CRABBOX_TTL',
  idleTimeout: 'LOOPCLAW_SANDBOX_CRABBOX_IDLE_TIMEOUT',
  remoteDir: 'LOOPCLAW_SANDBOX_CRABBOX_REMOTE_DIR',
  leaseId: 'LOOPCLAW_SANDBOX_CRABBOX_LEASE_ID',
} as const

/** The variables `LOOPCLAW_SANDBOX_BACKEND=mxc` reads. Path lists are separated by `;`, as on Windows. */
export const MXC_VARIABLES = {
  executor: 'LOOPCLAW_SANDBOX_MXC_EXECUTOR',
  network: 'LOOPCLAW_SANDBOX_MXC_NETWORK',
  readonlyPaths: 'LOOPCLAW_SANDBOX_MXC_READONLY_PATHS',
  readwritePaths: 'LOOPCLAW_SANDBOX_MXC_READWRITE_PATHS',
} as const

function setting(env: Env, name: string): string | undefined {
  const value = env[name]?.trim()
  return value === undefined || value === '' ? undefined : value
}

function list(env: Env, name: string, separator: string): string[] {
  return (setting(env, name) ?? '').split(separator).map((item) => item.trim()).filter((item) => item !== '')
}

/** A stable lowercase name piece for `session`: its letters and digits, then a hash, so two sessions never share one. */
function sessionSlug(session: string): string {
  const readable = session.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
  const hash = createHash('sha256').update(session).digest('hex').slice(0, 8)
  return readable === '' ? hash : `${readable}-${hash}`
}

/** What a test injects for the openshell, crabbox and mxc backends: their probes and the process spawn. */
export interface LeasedBackendDeps {
  readonly openshellProbe?: (target: OpenShellTarget) => OpenShellProbe
  readonly openshellSpawn?: SshSpawn
  readonly crabboxProbe?: (target: CrabboxTarget) => CrabboxProbe
  readonly crabboxSpawn?: SshSpawn
  readonly mxcProbe?: (executorPath: string) => MxcProbe
  readonly mxcSpawn?: SshSpawn
}

/**
 * The OpenShell sandbox of `session` from `LOOPCLAW_SANDBOX_OPENSHELL_*`: named `loopclaw-<session>`
 * unless `LOOPCLAW_SANDBOX_OPENSHELL_NAME` names one, created without auto providers. Validated by the
 * framework; a refusal names `LOOPCLAW_SANDBOX_BACKEND` and quotes the field.
 */
export function readOpenShellTarget(env: Env, session: string = MAIN_SESSION_KEY): OpenShellTarget {
  const v = OPENSHELL_VARIABLES
  const providers = list(env, v.providers, ',')
  const optional: Record<string, string | undefined> = {
    openshellBin: setting(env, v.bin),
    gateway: setting(env, v.gateway),
    gatewayEndpoint: setting(env, v.gatewayEndpoint),
    workspace: setting(env, v.workspace),
    from: setting(env, v.from),
    policy: setting(env, v.policy),
    remoteWorkDir: setting(env, v.remoteDir),
  }
  const target: OpenShellTarget = {
    sandboxName: setting(env, v.name) ?? `loopclaw-${sessionSlug(session)}`,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    ...(providers.length === 0 ? {} : { providers }),
  }
  return withLoopClawSandboxRefusals(() => {
    try {
      validateOpenShellConfig(target)
    } catch (error) {
      throw new SandboxPostureError(`${SANDBOX_SETTING_NAMES.backend}=openshell: ${(error as Error).message}`, SANDBOX_SETTING_NAMES.backend, { cause: error })
    }
    return target
  })
}

/**
 * The Crabbox lease of `session` from `LOOPCLAW_SANDBOX_CRABBOX_*`. Its id is fixed per workspace and
 * session (a hash of both) unless `LOOPCLAW_SANDBOX_CRABBOX_LEASE_ID` names one, so a restart replays
 * the same machine. Every Crabbox call runs from `workspace`, which owns the lease's claim.
 */
export function readCrabboxTarget(env: Env, workspace: string, session: string = MAIN_SESSION_KEY): CrabboxTarget {
  const v = CRABBOX_VARIABLES
  const optional: Record<string, string | undefined> = {
    crabboxBin: setting(env, v.bin),
    provider: setting(env, v.provider),
    machineClass: setting(env, v.machineClass),
    ttl: setting(env, v.ttl),
    idleTimeout: setting(env, v.idleTimeout),
    remoteWorkDir: setting(env, v.remoteDir),
  }
  const target: CrabboxTarget = {
    leaseId: setting(env, v.leaseId) ?? `cbx_${createHash('sha256').update(`${workspace}\0${session}`).digest('hex').slice(0, 12)}`,
    repoDir: workspace,
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  }
  return withLoopClawSandboxRefusals(() => {
    try {
      validateCrabboxConfig(target)
    } catch (error) {
      throw new SandboxPostureError(`${SANDBOX_SETTING_NAMES.backend}=crabbox: ${(error as Error).message}`, SANDBOX_SETTING_NAMES.backend, { cause: error })
    }
    return target
  })
}

/** The MXC executor and grants from `LOOPCLAW_SANDBOX_MXC_*`; the executor path is required. */
export function readMxcSettings(env: Env): { readonly executorPath: string; readonly network: 'none' | 'default'; readonly additionalReadonlyPaths: string[]; readonly additionalReadwritePaths: string[] } {
  const v = MXC_VARIABLES
  const executorPath = setting(env, v.executor)
  if (executorPath === undefined) {
    throw new LoopClawConfigError(`${SANDBOX_SETTING_NAMES.backend}=mxc needs ${v.executor}, the absolute path of wxc-exec.exe`, { variable: v.executor })
  }
  const network = setting(env, v.network) ?? 'none'
  if (network !== 'none' && network !== 'default') {
    throw new LoopClawConfigError(`${v.network} must be none or default; got "${network}"`, { variable: v.network })
  }
  return {
    executorPath,
    network,
    additionalReadonlyPaths: list(env, v.readonlyPaths, ';'),
    additionalReadwritePaths: list(env, v.readwritePaths, ';'),
  }
}

/**
 * An `OpenShellSandbox` for `session` over `toolRoot`: mirrored around every command by default, or
 * seeded from it once with `LOOPCLAW_SANDBOX_OPENSHELL_MODE=remote`. Only `workspace-write` is
 * accepted, as for ssh.
 */
export function createOpenShellBackend(mode: SandboxMode, toolRoot: string, env: Env, deps: LeasedBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  const target = readOpenShellTarget(env, session)
  // A conflict is reported in the command's stderr, not thrown: `shell_exec` would otherwise lose the
  // output of a command that did run, and the agent needs both.
  const workspace = readOpenShellMode(env) === 'mirror' ? { mirrorFrom: toolRoot, mirrorConflicts: 'report' as const } : { seedFrom: toolRoot }
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('openshell', mode, '', {
      names: SANDBOX_SETTING_NAMES,
      openshell: { ...target, ...workspace, ...(deps.openshellSpawn === undefined ? {} : { spawn: deps.openshellSpawn }) },
    }),
  )
}

/**
 * A `CrabboxSandbox` for `session`, its claim owned by `toolRoot` and its remote directory seeded
 * from it on first use; only `workspace-write` is accepted.
 */
export function createCrabboxBackend(mode: SandboxMode, toolRoot: string, env: Env, deps: LeasedBackendDeps = {}, session: string = MAIN_SESSION_KEY): SandboxBackend {
  const target = readCrabboxTarget(env, toolRoot, session)
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('crabbox', mode, '', {
      names: SANDBOX_SETTING_NAMES,
      crabbox: { ...target, seedFrom: toolRoot, ...(deps.crabboxSpawn === undefined ? {} : { spawn: deps.crabboxSpawn }) },
    }),
  )
}

/** An `MxcSandbox` over `workDir`, read-only under `read-only`; `danger-full-access` is refused. */
export function createMxcBackend(mode: SandboxMode, workDir: string, env: Env, deps: LeasedBackendDeps = {}): SandboxBackend {
  const settings = readMxcSettings(env)
  return withLoopClawSandboxRefusals(() =>
    buildSandboxBackendFor('mxc', mode, workDir, {
      names: SANDBOX_SETTING_NAMES,
      mxc: { ...settings, ...(deps.mxcSpawn === undefined ? {} : { spawn: deps.mxcSpawn }) },
    }),
  )
}

/**
 * Refuses to start unless the backend's runtime answers: the `openshell` CLI and its gateway, the
 * Crabbox provider's capabilities (an offline check), or the MXC executor on a Windows host.
 */
export function checkLeasedBackendAvailable(kind: 'openshell' | 'crabbox' | 'mxc', env: Env, workspace: string, deps: LeasedBackendDeps = {}): void {
  withLoopClawSandboxRefusals(() =>
    assertSandboxBackendReachable(kind, {
      names: SANDBOX_SETTING_NAMES,
      ...(kind === 'openshell' ? { openshell: readOpenShellTarget(env) } : {}),
      ...(kind === 'crabbox' ? { crabbox: readCrabboxTarget(env, workspace) } : {}),
      ...(kind === 'mxc' ? { mxcExecutorPath: readMxcSettings(env).executorPath } : {}),
      ...(deps.openshellProbe === undefined ? {} : { openshellProbe: deps.openshellProbe }),
      ...(deps.crabboxProbe === undefined ? {} : { crabboxProbe: deps.crabboxProbe }),
      ...(deps.mxcProbe === undefined ? {} : { mxcProbe: deps.mxcProbe }),
    }),
  )
}
