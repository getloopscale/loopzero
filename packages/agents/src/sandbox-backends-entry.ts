// `loopzero-agents/sandbox-backends`: execution backends this layer adds to the SDK's
// `SandboxBackend` contract. Its own subpath because `loopzero-agents/sandbox` is a pure re-export of
// `loopzero-sdk/sandbox`, pinned symbol for symbol by `tests/unit/subpath-surface.test.ts`; a symbol
// of this layer there would be one the source lacks.
//
//   PodmanSandbox   the SDK's DockerSandbox run through rootless Podman (same mounts, network and limits)
//   SshSandbox      commands run on a remote host over OpenSSH, in a working directory there
//   SshFilesystem   the file tools' FilesystemBackend over the same SSH target and directory
//   SshCheckout     a disposable git checkout on that host, made from a bundle and bundled back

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

// The types the signatures above name, so a consumer of this subpath can write them without a
// second import: the SDK's filesystem contract and the `child_process` pair in `SshSpawn`.
export { FilesystemBackend } from 'loopzero-sdk/filesystem'
export type { FilesystemProvider } from 'loopzero-sdk/filesystem'
export type { FileStat, WriteFileOptions } from 'loopzero-sdk/filesystem'
export type { ChildProcess, SpawnOptions } from 'node:child_process'
