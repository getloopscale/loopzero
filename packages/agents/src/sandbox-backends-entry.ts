// `loopzero-agents/sandbox-backends`: execution backends this layer adds to the SDK's
// `SandboxBackend` contract. Its own subpath because `loopzero-agents/sandbox` is a pure re-export of
// `loopzero-sdk/sandbox`; a symbol
// of this layer there would be one the source lacks.
//
//   PodmanSandbox   the SDK's DockerSandbox run through rootless Podman (same mounts, network and limits)
//   SshSandbox      commands run on a remote host over OpenSSH, in a working directory there
//   SshFilesystem   the file tools' FilesystemBackend over the same SSH target and directory
//   SshCheckout     a disposable git checkout on that host, made from a bundle and bundled back
//   OpenShellSandbox  commands run in an NVIDIA OpenShell sandbox, created through the openshell CLI, over its SSH proxy
//   WorkspaceMirror  a local directory copied into a remote sandbox before each command and reconciled back after
//   CrabboxSandbox  commands run on a machine leased through the Crabbox CLI under a fixed lease id
//   MxcSandbox      each command in its own Microsoft MXC Windows ProcessContainer (wxc-exec)
//   startSandboxBrowserObserver  a sandboxed Chromium a person watches through noVNC, view-only by default

export {
  assertRootlessPodman,
  DEFAULT_PODMAN_IMAGE,
  detectPodman,
  listPodmanSandboxContainers,
  PodmanCommandError,
  PodmanSandbox,
  removePodmanSandboxContainers,
  withKeepIdUserNamespace,
} from './sandbox-backends/podman-sandbox.js'
export type {
  PodmanDetection,
  PodmanProbeSpawn,
  PodmanSandboxConfig,
} from './sandbox-backends/podman-sandbox.js'

export {
  buildSshArgs,
  detectSsh,
  probeSshTarget,
  REMOTE_EXEC_SCRIPT,
  REMOTE_WORKDIR_EXIT_CODE,
  remoteExecCommand,
  SSH_FAILURE_EXIT_CODE,
  SshSandbox,
  validateSshTarget,
} from './sandbox-backends/ssh-sandbox.js'
export type {
  SshDetection,
  SshProbe,
  SshRunResult,
  SshSandboxConfig,
  SshSpawn,
  SshTarget,
} from './sandbox-backends/ssh-sandbox.js'

export { openSshCheckout, SshCheckoutError } from './sandbox-backends/ssh-checkout.js'
export type { OpenSshCheckoutOptions, SshCheckout } from './sandbox-backends/ssh-checkout.js'

export {
  buildOpenShellSshArgs,
  DEFAULT_OPENSHELL_REMOTE_DIR,
  isOpenShellSandboxMissing,
  OpenShellCommandError,
  OpenShellSandbox,
  openShellCreateArgs,
  openShellGlobalArgs,
  parseOpenShellPhase,
  prepareOpenShellSshConfig,
  probeOpenShell,
  validateOpenShellConfig,
} from './sandbox-backends/openshell-sandbox.js'
export type {
  OpenShellProbe,
  OpenShellProbeSpawn,
  OpenShellSandboxConfig,
  OpenShellTarget,
} from './sandbox-backends/openshell-sandbox.js'

export {
  CRABBOX_LEASE_ID_PATTERN,
  CRABBOX_SANDBOX_SLUG,
  CrabboxCommandError,
  crabboxExecArgs,
  CrabboxLeaseRetiredError,
  CrabboxSandbox,
  crabboxWarmupArgs,
  DEFAULT_CRABBOX_REMOTE_DIR,
  mintCrabboxLeaseId,
  parseCrabboxCapability,
  parseCrabboxInspection,
  probeCrabbox,
  validateCrabboxConfig,
} from './sandbox-backends/crabbox-sandbox.js'
export type {
  CrabboxCapability,
  CrabboxLeaseState,
  CrabboxProbe,
  CrabboxProbeSpawn,
  CrabboxSandboxConfig,
  CrabboxTarget,
} from './sandbox-backends/crabbox-sandbox.js'

export {
  buildMxcCommandLine,
  buildMxcContainerRequest,
  buildMxcEnvironment,
  MXC_ISOLATION_TIERS,
  MXC_SCHEMA_VERSION,
  mxcBaselineReadonlyPaths,
  mxcExecutorArgs,
  MxcSandbox,
  probeMxcExecutor,
  validateMxcConfig,
} from './sandbox-backends/mxc-sandbox.js'
export type {
  MxcContainerRequest,
  MxcProbe,
  MxcProbeSpawn,
  MxcRequestInput,
  MxcSandboxConfig,
} from './sandbox-backends/mxc-sandbox.js'

export { REMOTE_FILESYSTEM_SCRIPT, SshFilesystem } from './sandbox-backends/ssh-filesystem.js'
export type { SshFilesystemConfig, SshFilesystemLimits } from './sandbox-backends/ssh-filesystem.js'

export {
  DEFAULT_MAX_SEED_BYTES,
  REMOTE_SEED_MARKER,
  RemoteWorkspaceSeedError,
  seedRemoteWorkspace,
  tarArchive,
} from './sandbox-backends/remote-workspace.js'
export type {
  RemoteShellChannel,
  RemoteShellRunOptions,
  SeedRemoteWorkspaceOptions,
} from './sandbox-backends/remote-workspace.js'

// OpenClaw's `mirror` workspace mode over any remote shell: the local directory stays the source of
// truth, uploaded before each command and reconciled back after it against what was uploaded.
export {
  WorkspaceMirror,
  WorkspaceMirrorConflictError,
} from './sandbox-backends/workspace-mirror.js'
export type { MirrorOutcome, WorkspaceMirrorOptions } from './sandbox-backends/workspace-mirror.js'
export type { MirrorConflict } from './sandbox-backends/mirror-merge.js'
export { WorkspaceMirrorError } from './sandbox-backends/mirror-archive.js'
export type { WorkspaceMirrorStep } from './sandbox-backends/mirror-archive.js'

// How a product chooses and checks its sandbox: backend kind, mode per session, the ssh target from
// its own settings, the host-tools posture refusals and the start report lines. Every refusal is a
// `SandboxPostureError` naming the product's setting.
export {
  assertHostToolsPosture,
  assertSandboxBackendReachable,
  buildSandboxBackendFor,
  isSandboxEnforced,
  narrowSandboxModeForSession,
  parseSandboxBackendKind,
  parseSandboxModeSetting,
  parseSessionSandboxScope,
  readSshTargetSettings,
  SANDBOX_BACKEND_KINDS,
  SandboxPostureError,
  sandboxPostureReportLines,
} from './sandbox-backends/sandbox-posture.js'
export type {
  HostToolsPostureInput,
  ProtectedSandboxPath,
  SandboxBackendBuildOptions,
  SandboxBackendKind,
  SandboxReachabilityOptions,
  SandboxSettingNames,
  SessionSandboxScope,
  SshTargetSettingNames,
} from './sandbox-backends/sandbox-posture.js'

export {
  dockerLabelledEngine,
  listLabelledSandboxContainers,
  podmanLabelledEngine,
  recreateLabelledSandboxContainers,
} from './sandbox-backends/labelled-containers.js'
export type {
  LabelledContainerEngine,
  LabelledSandboxContainer,
  RecreateLabelledOptions,
  RecreateLabelledResult,
  SandboxContainerLabelKeys,
} from './sandbox-backends/labelled-containers.js'

// A person watching a sandboxed browser live: one container with Chromium, Xvfb, x11vnc and noVNC,
// published on loopback only, behind a gateway whose URLs open one view-only connection each.
export {
  prepareSandboxBrowserImage,
  startSandboxBrowserObserver,
} from './sandbox-backends/browser-observer.js'
export {
  SANDBOX_BROWSER_BASE_IMAGE,
  SANDBOX_BROWSER_CDP_PORT,
  SANDBOX_BROWSER_DOCKERFILE,
  SANDBOX_BROWSER_IMAGE,
  SANDBOX_BROWSER_LABEL,
  SANDBOX_BROWSER_NOVNC_PORT,
  SANDBOX_BROWSER_PUBLISHED_IMAGE,
} from './sandbox-backends/sandbox-browser-image.js'
export type {
  IssuedObserverUrl,
  SandboxBrowserCdp,
  SandboxBrowserObserver,
  SandboxBrowserObserverOptions,
} from './sandbox-backends/browser-observer.js'
export { BrowserObserverError, createObserverTickets } from './sandbox-backends/observer-tickets.js'
export type {
  IssuedObserverTicket,
  ObserverTicketCheck,
  ObserverTickets,
  ObserverTicketsOptions,
} from './sandbox-backends/observer-tickets.js'

// The types the signatures above name, so a consumer of this subpath can write them without a
// second import: the SDK's filesystem contract and the `child_process` pair in `SshSpawn`.
export { FilesystemBackend } from 'loopzero-sdk/filesystem'
export type { FilesystemProvider } from 'loopzero-sdk/filesystem'
export type { FileStat, WriteFileOptions } from 'loopzero-sdk/filesystem'
export type { ChildProcess, SpawnOptions } from 'node:child_process'
