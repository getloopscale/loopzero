/**
 * The sandbox posture of an agent product: which execution backend its shell runs on, in which mode,
 * for which session, and whether a start with host tools on is safe enough to proceed.
 *
 * Every function here decides from values the product read, and refuses with a
 * {@link SandboxPostureError} naming the product's own setting. The product supplies those names in
 * {@link SandboxSettingNames}, so a refusal tells the operator which variable or key to fix, and the
 * wording is the same whatever the product calls its settings.
 *
 * The primitives are the SDK's (`createSandboxBackend`, `resolveSandboxPosture`, `writableRootsFor`,
 * `DockerSandbox`, `LinuxSandbox`) and this layer's (`PodmanSandbox`, `SshSandbox`): nothing here
 * confines a command itself, it only chooses and checks.
 *
 * @public
 */

import { realpathSync } from 'node:fs'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import {
  createSandboxBackend,
  DockerSandbox,
  LinuxSandbox,
  resolveSandboxPosture,
  SANDBOX_MODES,
  writableRootsFor,
} from 'loopzero-sdk/sandbox'
import type {
  BwrapDetection,
  DockerRunner,
  SandboxBackend,
  SandboxMode,
} from 'loopzero-sdk/sandbox'

import { isWithin, resolveRealPath, SymlinkLoopError } from '../tools/real-path.js'

import { CrabboxSandbox, probeCrabbox } from './crabbox-sandbox.js'
import type { CrabboxProbe, CrabboxSandboxConfig, CrabboxTarget } from './crabbox-sandbox.js'
import { MxcSandbox, probeMxcExecutor } from './mxc-sandbox.js'
import type { MxcProbe, MxcSandboxConfig } from './mxc-sandbox.js'
import { OpenShellSandbox, probeOpenShell } from './openshell-sandbox.js'
import type {
  OpenShellProbe,
  OpenShellSandboxConfig,
  OpenShellTarget,
} from './openshell-sandbox.js'
import { assertRootlessPodman, PodmanSandbox } from './podman-sandbox.js'
import type { PodmanProbeSpawn } from './podman-sandbox.js'
import { detectSsh, probeSshTarget, SshSandbox, validateSshTarget } from './ssh-sandbox.js'
import type { SshProbe, SshSpawn, SshTarget } from './ssh-sandbox.js'

/** A start the sandbox posture cannot make safe, or a sandbox setting with a value it does not accept. */
export class SandboxPostureError extends LoopZeroAgentError {
  override readonly name = 'SandboxPostureError'
  override readonly code = 'sandbox_posture_refused' as const
  /** The product's setting to fix, as named in {@link SandboxSettingNames} (or a protected path's own). */
  readonly setting: string
  constructor(message: string, setting: string, options: { readonly cause?: unknown } = {}) {
    // not retryable: the same settings on the same host are refused the same way
    super(message, {
      code: 'sandbox_posture_refused',
      isRetryable: false,
      ...('cause' in options ? { cause: options.cause } : {}),
    })
    this.setting = setting
  }
}

/** The product's names for the fields of an {@link SshTarget}, one setting each. */
export interface SshTargetSettingNames {
  readonly host: string
  readonly user: string
  readonly port: string
  readonly identityFile: string
  readonly remoteWorkDir: string
  readonly knownHostsFile: string
}

/** The product's names for its sandbox settings. Refusals quote them; values are never secrets. */
export interface SandboxSettingNames {
  /** The setting holding the {@link SandboxMode}. */
  readonly mode: string
  /** The setting holding the {@link SessionSandboxScope}. */
  readonly sessions: string
  /** The setting holding the {@link SandboxBackendKind}. */
  readonly backend: string
  /** The setting that turns host tools on; refusals write it as `<hostTools>=on`. */
  readonly hostTools: string
  /** The settings of the ssh backend's target. */
  readonly ssh: SshTargetSettingNames
}

/** The execution backends a product can choose, in the order a refusal lists them. */
export const SANDBOX_BACKEND_KINDS = [
  'bwrap',
  'docker',
  'podman',
  'ssh',
  'openshell',
  'crabbox',
  'mxc',
] as const
/** One of {@link SANDBOX_BACKEND_KINDS}. */
export type SandboxBackendKind = (typeof SANDBOX_BACKEND_KINDS)[number]

/** Which sessions the chosen mode binds: every one, or every one but the main session. */
export type SessionSandboxScope = 'all' | 'non-main'

function trimmed(raw: string | undefined): string {
  return raw?.trim() ?? ''
}

/**
 * The sandbox mode a setting holds: blank or unset is `fallback`, one of the SDK's three modes is
 * itself, anything else is refused naming `setting` and the modes.
 */
export function parseSandboxModeSetting(
  raw: string | undefined,
  options: { readonly setting: string; readonly fallback: SandboxMode },
): SandboxMode {
  const value = trimmed(raw)
  if (value === '') return options.fallback
  if ((SANDBOX_MODES as readonly string[]).includes(value)) return value as SandboxMode
  throw new SandboxPostureError(
    `${options.setting} must be one of ${SANDBOX_MODES.join(', ')}; got "${value}"`,
    options.setting,
  )
}

/** The session scope a setting holds: blank, unset or `all` is `all`, `non-main` is itself, anything else is refused. */
export function parseSessionSandboxScope(
  raw: string | undefined,
  setting: string,
): SessionSandboxScope {
  const value = trimmed(raw)
  if (value === '' || value === 'all') return 'all'
  if (value === 'non-main') return 'non-main'
  throw new SandboxPostureError(`${setting} must be one of all, non-main; got "${value}"`, setting)
}

/**
 * The mode one session runs. Under `all`, and for the main session, it is the chosen mode. Any other
 * session under `non-main` runs `workspace-write`, or `read-only` when that was chosen: a session is
 * never given more than the chosen mode allows.
 */
export function narrowSandboxModeForSession(
  chosen: SandboxMode,
  scope: SessionSandboxScope,
  sessionKey: string,
  mainSessionKey: string,
): SandboxMode {
  if (scope === 'all' || sessionKey === mainSessionKey) return chosen
  return chosen === 'read-only' ? 'read-only' : 'workspace-write'
}

/** The backend a setting holds: blank or unset is `bwrap`, anything but one of {@link SANDBOX_BACKEND_KINDS} is refused. */
export function parseSandboxBackendKind(
  raw: string | undefined,
  setting: string,
): SandboxBackendKind {
  const value = trimmed(raw)
  if (value === '') return 'bwrap'
  if ((SANDBOX_BACKEND_KINDS as readonly string[]).includes(value))
    return value as SandboxBackendKind
  throw new SandboxPostureError(
    `${setting} must be one of ${SANDBOX_BACKEND_KINDS.join(', ')}; got "${value}"`,
    setting,
  )
}

/**
 * The ssh target from the product's settings in `values`: host, user, key path and remote directory
 * are required, the port must be digits and defaults to 22, the known_hosts file is optional. The
 * target is then checked by `validateSshTarget`; its refusal is carried as the cause, and the
 * setting named is the one for the field it complains about.
 */
export function readSshTargetSettings(
  values: Readonly<Record<string, string | undefined>>,
  names: Pick<SandboxSettingNames, 'backend' | 'ssh'>,
  options: { readonly sshBin?: string } = {},
): SshTarget {
  const portText = trimmed(values[names.ssh.port])
  if (portText !== '' && !/^\d+$/.test(portText)) {
    throw new SandboxPostureError(
      `${names.ssh.port} must be a port number; got "${portText}"`,
      names.ssh.port,
    )
  }
  const required = (setting: string): string => {
    const value = trimmed(values[setting])
    if (value === '')
      throw new SandboxPostureError(`${names.backend}=ssh needs ${setting}`, setting)
    return value
  }
  const knownHostsFile = trimmed(values[names.ssh.knownHostsFile])
  const target: SshTarget = {
    host: required(names.ssh.host),
    user: required(names.ssh.user),
    identityFile: required(names.ssh.identityFile),
    remoteWorkDir: required(names.ssh.remoteWorkDir),
    ...(portText === '' ? {} : { port: Number(portText) }),
    ...(knownHostsFile === '' ? {} : { knownHostsFile }),
    ...(options.sshBin === undefined ? {} : { sshBin: options.sshBin }),
  }
  try {
    validateSshTarget(target)
  } catch (error) {
    throw new SandboxPostureError(
      `${names.backend}=ssh: ${(error as Error).message}`,
      settingOfSshField(error as Error, names),
      {
        cause: error,
      },
    )
  }
  return target
}

/** The setting a `validateSshTarget` message is about, from the field it names; the backend setting otherwise. */
function settingOfSshField(
  error: Error,
  names: Pick<SandboxSettingNames, 'backend' | 'ssh'>,
): string {
  const fields = Object.keys(names.ssh) as (keyof SshTargetSettingNames)[]
  const field = fields.find(
    (key) => error.message.includes(` ${key} `) || error.message.includes(` ${key}=`),
  )
  return field === undefined ? names.backend : names.ssh[field]
}

/** What {@link buildSandboxBackendFor} builds the backend with, besides its kind, mode and directory. */
export interface SandboxBackendBuildOptions {
  readonly names: Pick<SandboxSettingNames, 'mode' | 'backend' | 'hostTools'>
  /** Labels every docker or podman container carries, so the product can list and remove its own. */
  readonly containerLabels?: Readonly<Record<string, string>>
  /** The `keepLast` key of a docker or podman backend: the latest container of this key is kept after it exits. */
  readonly keepLastKey?: string
  /** The target of the ssh backend, required for `ssh` (read with {@link readSshTargetSettings}). */
  readonly sshTarget?: SshTarget
  readonly dockerRunner?: DockerRunner
  readonly podmanRunner?: DockerRunner
  readonly sshSpawn?: SshSpawn
  /** The `openshell` backend's sandbox, required for `openshell`. */
  readonly openshell?: OpenShellSandboxConfig
  /** The `crabbox` backend's lease, required for `crabbox`. */
  readonly crabbox?: CrabboxSandboxConfig
  /** The `mxc` backend's executor and grants, required for `mxc`; its workspace is `workDir` and its access follows the mode. */
  readonly mxc?: Omit<MxcSandboxConfig, 'workDir' | 'readOnlyWorkspace'>
  /** The bubblewrap detection of the `bwrap` backend. Default: the SDK's. */
  readonly detect?: () => BwrapDetection
  /** Where the `bwrap` backend's fallback warning goes. Default: the SDK's. */
  readonly warn?: (message: string) => void
}

/**
 * The backend of `kind` running in `mode` over `workDir`.
 *
 * - `bwrap`: the SDK's `createSandboxBackend`, a kernel-confined `LinuxSandbox` where bubblewrap
 *   works and the SDK's fallback otherwise.
 * - `docker` and `podman`: a container with the workspace mounted read-write, or read-only under
 *   `read-only`. A container is always confined, so `danger-full-access` is refused, never downgraded.
 * - `ssh`: commands run in the remote directory. Only `workspace-write` is accepted: a remote host
 *   cannot be held read-only from here, and nothing runs on this machine; `workDir` is not used.
 * - `openshell` and `crabbox`: the same rule as `ssh`, for an OpenShell sandbox and a Crabbox lease.
 * - `mxc`: a Windows ProcessContainer over `workDir`, granted read-write, or read-only under
 *   `read-only`; `danger-full-access` is refused like a container's.
 */
export function buildSandboxBackendFor(
  kind: SandboxBackendKind,
  mode: SandboxMode,
  workDir: string,
  options: SandboxBackendBuildOptions,
): SandboxBackend {
  if (kind === 'docker' || kind === 'podman')
    return buildContainerBackend(kind, mode, workDir, options)
  if (kind === 'ssh') return buildSshBackend(mode, options)
  if (kind === 'openshell' || kind === 'crabbox') return buildLeasedBackend(kind, mode, options)
  if (kind === 'mxc') return buildMxcBackend(mode, workDir, options)
  return createSandboxBackend({
    mode,
    workDir,
    ...(options.detect === undefined ? {} : { detect: options.detect }),
    ...(options.warn === undefined ? {} : { warn: options.warn }),
  })
}

function buildContainerBackend(
  kind: 'docker' | 'podman',
  mode: SandboxMode,
  workDir: string,
  options: SandboxBackendBuildOptions,
): SandboxBackend {
  const { names } = options
  if (mode === 'danger-full-access') {
    throw new SandboxPostureError(
      `${names.backend}=${kind} cannot honor ${names.mode}=danger-full-access: a container is always confined; choose workspace-write or read-only, or ${names.backend}=bwrap`,
      names.backend,
    )
  }
  const runner = kind === 'docker' ? options.dockerRunner : options.podmanRunner
  const config = {
    workDir,
    ...(runner === undefined ? {} : { runner }),
    readOnlyWorkspace: mode === 'read-only',
    ...(options.containerLabels === undefined ? {} : { labels: { ...options.containerLabels } }),
    ...(options.keepLastKey === undefined ? {} : { keepLast: { key: options.keepLastKey } }),
  }
  return kind === 'docker' ? new DockerSandbox(config) : new PodmanSandbox(config)
}

function buildSshBackend(mode: SandboxMode, options: SandboxBackendBuildOptions): SandboxBackend {
  const { names } = options
  if (mode !== 'workspace-write') {
    throw new SandboxPostureError(
      `${names.backend}=ssh runs the shell on a remote host and cannot honor ${mode}; it needs ${names.hostTools}=on and ${names.mode}=workspace-write`,
      names.backend,
    )
  }
  if (options.sshTarget === undefined) {
    throw new SandboxPostureError(
      `${names.backend}=ssh needs an ssh target to build the backend`,
      names.backend,
    )
  }
  return new SshSandbox({
    ...options.sshTarget,
    ...(options.sshSpawn === undefined ? {} : { spawn: options.sshSpawn }),
  })
}

function buildLeasedBackend(
  kind: 'openshell' | 'crabbox',
  mode: SandboxMode,
  options: SandboxBackendBuildOptions,
): SandboxBackend {
  const { names } = options
  if (mode !== 'workspace-write') {
    throw new SandboxPostureError(
      `${names.backend}=${kind} runs the shell on another machine and cannot honor ${mode}; it needs ${names.hostTools}=on and ${names.mode}=workspace-write`,
      names.backend,
    )
  }
  const config = kind === 'openshell' ? options.openshell : options.crabbox
  if (config === undefined) {
    throw new SandboxPostureError(
      `${names.backend}=${kind} needs its ${kind} settings to build the backend`,
      names.backend,
    )
  }
  try {
    return kind === 'openshell'
      ? new OpenShellSandbox(config as OpenShellSandboxConfig)
      : new CrabboxSandbox(config as CrabboxSandboxConfig)
  } catch (error) {
    throw new SandboxPostureError(
      `${names.backend}=${kind}: ${(error as Error).message}`,
      names.backend,
      { cause: error },
    )
  }
}

function buildMxcBackend(
  mode: SandboxMode,
  workDir: string,
  options: SandboxBackendBuildOptions,
): SandboxBackend {
  const { names } = options
  if (mode === 'danger-full-access') {
    throw new SandboxPostureError(
      `${names.backend}=mxc cannot honor ${names.mode}=danger-full-access: a ProcessContainer is always confined; choose workspace-write or read-only, or ${names.backend}=bwrap`,
      names.backend,
    )
  }
  if (options.mxc === undefined) {
    throw new SandboxPostureError(
      `${names.backend}=mxc needs its executor settings to build the backend`,
      names.backend,
    )
  }
  try {
    return new MxcSandbox({ ...options.mxc, workDir, readOnlyWorkspace: mode === 'read-only' })
  } catch (error) {
    throw new SandboxPostureError(
      `${names.backend}=mxc: ${(error as Error).message}`,
      names.backend,
      { cause: error },
    )
  }
}

/** What {@link assertSandboxBackendReachable} probes with; a test passes its own. */
export interface SandboxReachabilityOptions {
  readonly names: Pick<SandboxSettingNames, 'backend' | 'ssh'>
  /** The ssh target, required for `ssh`. */
  readonly sshTarget?: SshTarget
  readonly podmanProbe?: PodmanProbeSpawn
  /** Replaces the client detection and the target probe of the ssh backend. */
  readonly sshProbe?: (target: SshTarget) => SshProbe
  /** The OpenShell sandbox, required for `openshell`. */
  readonly openshell?: OpenShellTarget
  /** Replaces the CLI and gateway probe of the openshell backend. */
  readonly openshellProbe?: (target: OpenShellTarget) => OpenShellProbe
  /** The Crabbox lease, required for `crabbox`. */
  readonly crabbox?: CrabboxTarget
  /** Replaces the capability check of the crabbox backend. */
  readonly crabboxProbe?: (target: CrabboxTarget) => CrabboxProbe
  /** The absolute path of `wxc-exec.exe`, required for `mxc`. */
  readonly mxcExecutorPath?: string
  /** Replaces the platform and host check of the mxc backend. */
  readonly mxcProbe?: (executorPath: string) => MxcProbe
}

/**
 * The start's fail-early check of a backend whose runtime lives outside the process. Podman must be
 * installed and rootless (the SDK's `SandboxNotAvailableError` is carried as the cause); the `ssh`
 * client must run (unless `sshProbe` is given) and the target must accept the key, pass host key
 * checking and have the remote directory. The `openshell` CLI must run and its gateway answer; the
 * `crabbox` provider must advertise claim-owned exec and repository-scoped cleanup (an offline check
 * that allocates nothing); the `mxc` executor must run on Windows and select an isolation tier.
 * `bwrap` and `docker` are not probed here: docker's first command reports a missing daemon, and
 * bwrap's posture is checked by {@link assertHostToolsPosture}.
 */
export function assertSandboxBackendReachable(
  kind: SandboxBackendKind,
  options: SandboxReachabilityOptions,
): void {
  const { names } = options
  if (kind === 'podman') {
    try {
      assertRootlessPodman(
        'podman',
        ...(options.podmanProbe === undefined ? [] : [options.podmanProbe]),
      )
    } catch (error) {
      throw new SandboxPostureError(
        `${names.backend}=podman: ${(error as Error).message}`,
        names.backend,
        { cause: error },
      )
    }
  }
  if (kind === 'ssh') {
    const target = options.sshTarget
    if (target === undefined) {
      throw new SandboxPostureError(
        `${names.backend}=ssh needs an ssh target to probe`,
        names.backend,
      )
    }
    if (options.sshProbe === undefined) {
      const client = detectSsh(target.sshBin)
      if (!client.ok)
        throw new SandboxPostureError(`${names.backend}=ssh: ${client.reason}`, names.backend)
    }
    const probe = (options.sshProbe ?? probeSshTarget)(target)
    if (!probe.ok) {
      throw new SandboxPostureError(
        `${names.backend}=ssh cannot use its target: ${probe.reason}`,
        names.ssh.host,
      )
    }
  }
  if (kind === 'openshell' || kind === 'crabbox' || kind === 'mxc') {
    const probe = probeRuntime(kind, options)
    if (!probe.ok) {
      throw new SandboxPostureError(
        `${names.backend}=${kind} cannot be used: ${probe.reason}`,
        names.backend,
      )
    }
  }
}

/** Runs the probe of a backend whose runtime is a CLI or an executor, refusing a missing setting. */
function probeRuntime(
  kind: 'openshell' | 'crabbox' | 'mxc',
  options: SandboxReachabilityOptions,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const missing = (what: string): SandboxPostureError =>
    new SandboxPostureError(
      `${options.names.backend}=${kind} needs ${what} to probe`,
      options.names.backend,
    )
  if (kind === 'openshell') {
    if (options.openshell === undefined) throw missing('its sandbox settings')
    return (options.openshellProbe ?? probeOpenShell)(options.openshell)
  }
  if (kind === 'crabbox') {
    if (options.crabbox === undefined) throw missing('its lease settings')
    return (options.crabboxProbe ?? probeCrabbox)(options.crabbox)
  }
  if (options.mxcExecutorPath === undefined) throw missing('the executor path')
  return (options.mxcProbe ?? probeMxcExecutor)(options.mxcExecutorPath)
}

/** True for a backend that keeps the shell off this machine's files: bwrap's kernel confinement, a container (Docker, Podman, an MXC ProcessContainer), or another machine (ssh, OpenShell, Crabbox). */
export function isSandboxEnforced(sandbox: SandboxBackend): boolean {
  return (
    sandbox instanceof LinuxSandbox ||
    sandbox instanceof DockerSandbox ||
    sandbox instanceof SshSandbox ||
    sandbox instanceof OpenShellSandbox ||
    sandbox instanceof CrabboxSandbox ||
    sandbox instanceof MxcSandbox
  )
}

/** A path the shell must not be able to rewrite, named by the product setting that chose it. */
export interface ProtectedSandboxPath {
  readonly path: string
  readonly setting: string
}

/** The facts {@link assertHostToolsPosture} decides from. */
export interface HostToolsPostureInput {
  /** False: host tools are off, and nothing is checked. */
  readonly hostTools: boolean
  /** The mode the operator chose. */
  readonly chosenMode: SandboxMode
  /** Whether the backend built for that mode is enforced ({@link isSandboxEnforced}). */
  readonly enforced: boolean
  /** The backend kind; absent is `bwrap`. */
  readonly backendKind?: SandboxBackendKind
  /** The real path of the directory the file tools write and the shell works in. */
  readonly toolRoot: string
  /** The real path of the product's workspace, which holds the SDK's `.loopzero` settings. */
  readonly workspace: string
  /** Every path the shell must not reach; the caller names them all, an empty list included. */
  readonly protectedPaths: readonly ProtectedSandboxPath[]
  readonly names: Pick<SandboxSettingNames, 'mode' | 'hostTools'>
  /** The bubblewrap detection the refusal's detail is read from. Default: the SDK's. */
  readonly detect?: () => BwrapDetection
}

/**
 * With host tools on, refuses a start the sandbox cannot make safe:
 *
 * - an unenforced backend, unless `danger-full-access` was chosen on purpose;
 * - a workspace inside a root the `workspace-write` sandbox also leaves writable (`/tmp`), where the
 *   shell could rewrite `.loopzero/settings.json`, whose hooks run outside the sandbox;
 * - a protected path (symlinks followed) inside any root the shell can write, the tool root included.
 *
 * Under `danger-full-access` the shell is unconfined by choice, so only the tool-root half of the last
 * check holds: the file tools write the tool root whatever the mode. A container or a remote host
 * writes no local path but the tool root, so its roots are the tool root alone.
 */
export function assertHostToolsPosture(input: HostToolsPostureInput): void {
  if (!input.hostTools) return
  const { names } = input
  if (input.chosenMode === 'danger-full-access') {
    for (const target of input.protectedPaths)
      refuseWritableProtectedPath(target, [input.toolRoot], names)
    return
  }
  if (!input.enforced) {
    const { detail } = resolveSandboxPosture({
      mode: input.chosenMode,
      ...(input.detect === undefined ? {} : { detect: input.detect }),
    })
    throw new SandboxPostureError(
      `${names.hostTools}=on needs an enforced sandbox (${names.mode}=${input.chosenMode}): ${detail}; install bubblewrap and allow unprivileged user namespaces, or set ${names.mode}=danger-full-access to run the shell unconfined on purpose`,
      names.mode,
    )
  }
  // The `workspace-write` roots under `read-only` too: `read-only`'s are none, which would make the
  // refusals below vacuous.
  const roots =
    input.backendKind !== undefined && input.backendKind !== 'bwrap'
      ? [input.toolRoot]
      : (writableRootsFor('workspace-write', input.toolRoot) ?? [])
  for (const root of roots) {
    // The workspace is a real path, so the root is compared as one too: bwrap binds what a
    // symlinked `/tmp` points at.
    if (root === input.toolRoot || !isWithin(input.workspace, realPathOrSelf(root))) continue
    throw new SandboxPostureError(
      `${names.hostTools}=on refuses the workspace ${input.workspace}: it lies under ${root}, which the sandboxed shell can write`,
      names.hostTools,
    )
  }
  for (const target of input.protectedPaths) refuseWritableProtectedPath(target, roots, names)
}

function refuseWritableProtectedPath(
  { path, setting }: ProtectedSandboxPath,
  roots: readonly string[],
  names: Pick<SandboxSettingNames, 'hostTools'>,
): void {
  let real: string
  try {
    real = resolveRealPath(path)
  } catch (error) {
    if (!(error instanceof SymlinkLoopError)) throw error
    throw new SandboxPostureError(
      `${names.hostTools}=on refuses ${setting} ${path}: ${error.message}`,
      setting,
    )
  }
  const root = roots.find((candidate) => isWithin(real, realPathOrSelf(candidate)))
  if (root === undefined) return
  throw new SandboxPostureError(
    `${names.hostTools}=on refuses ${setting} ${path}: it lies under ${root}, which the host tools can write`,
    setting,
  )
}

function realPathOrSelf(path: string): string {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a writable root of the sandbox, compared as a real path, never opened
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path
    throw error
  }
}

/**
 * The start report's lines about the sandbox itself: one when the shell runs unconfined on purpose
 * (`danger-full-access`), one for the ssh backend naming the remote directory the shell and the file
 * tools act on and the tools that can only act on the local tool root, and the same for the openshell
 * and crabbox backends, whose remote directory was seeded from the local tool root. Those lines assume
 * the product gives the file tools an `SshFilesystem` on the same target or sandbox. An openshell
 * sandbox with `mirrorFrom` gets its own line instead: the shell runs there, the file tools act on
 * the local tool root, which is copied in before and back after each command. Empty otherwise.
 */
export function sandboxPostureReportLines(mode: SandboxMode, sandbox: SandboxBackend): string[] {
  const lines: string[] = []
  if (mode === 'danger-full-access')
    lines.push('sandbox: off (danger-full-access), shell_exec runs unconfined')
  if (sandbox instanceof SshSandbox) {
    lines.push(
      `sandbox: ssh backend, shell_exec and the file tools act on ${sandbox.describe()}; apply_patch, view_image, read_pdf and extract_document are off (they act only on the local tool root)`,
    )
  }
  if (sandbox instanceof OpenShellSandbox && sandbox.mirrorDir !== undefined) {
    lines.push(
      `sandbox: shell_exec runs on ${sandbox.describe()}, mirrored from the local tool root before and after each command; the file tools act on the local tool root`,
    )
  } else if (sandbox instanceof OpenShellSandbox || sandbox instanceof CrabboxSandbox) {
    lines.push(
      `sandbox: shell_exec and the file tools act on ${sandbox.describe()}, seeded once from the local tool root; apply_patch, view_image, read_pdf and extract_document are off (they act only on the local tool root)`,
    )
  }
  return lines
}
