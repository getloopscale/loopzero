// `loopzero-agents/sandbox-backends`: execution backends this layer adds to the SDK's
// `SandboxBackend` contract. Its own subpath because `loopzero-agents/sandbox` is a pure re-export of
// `loopzero-sdk/sandbox`, pinned symbol for symbol by `tests/unit/subpath-surface.test.ts`; a symbol
// of this layer there would be one the source lacks.
//
//   PodmanSandbox   the SDK's DockerSandbox run through rootless Podman (same mounts, network and limits)
//   SshSandbox      commands run on a remote host over OpenSSH, in a working directory there
//   SshFilesystem   the file tools' FilesystemBackend over the same SSH target and directory
//   SshCheckout     a disposable git checkout on that host, made from a bundle and bundled back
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
  SshSandboxConfig,
  SshSpawn,
  SshTarget,
} from './sandbox-backends/ssh-sandbox.js'

export { openSshCheckout, SshCheckoutError } from './sandbox-backends/ssh-checkout.js'
export type { OpenSshCheckoutOptions, SshCheckout } from './sandbox-backends/ssh-checkout.js'

export { REMOTE_FILESYSTEM_SCRIPT, SshFilesystem } from './sandbox-backends/ssh-filesystem.js'
export type { SshFilesystemConfig } from './sandbox-backends/ssh-filesystem.js'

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
export { startSandboxBrowserObserver } from './sandbox-backends/browser-observer.js'
export {
  SANDBOX_BROWSER_BASE_IMAGE,
  SANDBOX_BROWSER_CDP_PORT,
  SANDBOX_BROWSER_DOCKERFILE,
  SANDBOX_BROWSER_IMAGE,
  SANDBOX_BROWSER_LABEL,
  SANDBOX_BROWSER_NOVNC_PORT,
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
