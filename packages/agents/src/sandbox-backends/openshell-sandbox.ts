/**
 * `OpenShellSandbox`: a `SandboxBackend` whose commands run in a sandbox that NVIDIA OpenShell
 * manages (https://github.com/ai-openshell/openshell, Apache-2.0).
 *
 * OpenShell is a control plane: an OpenShell gateway creates each sandbox on a compute driver
 * (Docker, Podman, a VM or Kubernetes) and confines it with its own policy (filesystem, process and
 * network rules enforced in the kernel, credentials injected only for approved endpoints). This
 * backend drives the `openshell` CLI the same way OpenClaw's OpenShell plugin does:
 *
 *   openshell [--gateway G] [--gateway-endpoint E] [--workspace W] sandbox get <name> --output json
 *   openshell ... sandbox create --name <name> [--from F] [--policy P] [--gpu] [--provider X]...
 *                 --auto-providers|--no-auto-providers --detach -- sleep infinity
 *   openshell ... sandbox ssh-config <name>
 *   openshell ... sandbox delete <name>
 *
 * and runs every command over the SSH configuration `ssh-config` prints, whose `ProxyCommand` is
 * `openshell ssh-proxy`: the channel reaches the sandbox through the gateway, with host key checking
 * pinned by OpenShell's own `known_hosts` file. The command runs under the same kill-on-disconnect
 * wrapper `SshSandbox` uses, so a timeout or an abort kills the remote process group.
 *
 * The sandbox is created on first use and kept: a later process with the same `sandboxName` reuses
 * it and its files. `remove()` deletes it. The remote working directory is OpenShell's `/sandbox` by
 * default. The workspace has three modes, as in OpenClaw:
 *
 * - `mirrorFrom` set (OpenClaw's default `mirror` mode): the local directory stays the source of
 *   truth. Before each command it is copied into the remote directory, and after the command the
 *   sandbox's changes are copied back and reconciled against what was uploaded ({@link WorkspaceMirror}).
 *   File tools act on the local directory.
 * - `seedFrom` set (OpenClaw's `remote` mode): the local directory is copied in once, while the
 *   remote directory is still empty, and the remote copy is the workspace from then on.
 * - neither: the remote directory is the workspace and nothing local is copied.
 *
 * What it isolates is this machine: the shell never runs here. What the sandbox itself may reach is
 * OpenShell's policy, which this backend does not read, so `networkPolicy` reports `unrestricted`
 * from LoopZero's point of view.
 *
 * @public
 */

import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, posix } from 'node:path'

import { ConfigurationError, LoopZeroAgentError } from 'loopzero-sdk/errors'
import {
  SandboxBackend,
  SandboxNotAvailableError,
  SandboxSecurityError,
  shellEscapePosix,
} from 'loopzero-sdk/sandbox'
import type { ExecuteResult, SandboxConfig, SandboxNetworkPolicy } from 'loopzero-sdk/sandbox'

import {
  ABORTED_EXIT_CODE,
  clientEnv,
  exitCodeOf,
  remoteExecCommand,
  remoteUploadCommand,
  runRemoteChannel,
} from './ssh-sandbox.js'
import type { SshRunResult, SshSpawn } from './ssh-sandbox.js'
import { seedRemoteWorkspace } from './remote-workspace.js'
import type { RemoteShellChannel, RemoteShellRunOptions } from './remote-workspace.js'
import { WorkspaceMirror, WorkspaceMirrorConflictError } from './workspace-mirror.js'

/** The directory OpenShell's default sandbox image gives the sandbox user. */
export const DEFAULT_OPENSHELL_REMOTE_DIR = '/sandbox'

const DEFAULT_CLI_TIMEOUT_MS = 120_000
/** First creation pulls an image; OpenClaw never gives `sandbox create` less than this either. */
const MIN_CREATE_TIMEOUT_MS = 300_000
const DEFAULT_READY_TIMEOUT_MS = 120_000
const READY_POLL_MS = 1_000
const CLI_OUTPUT_LIMIT = 1024 * 1024

/** Variables the `openshell` CLI (and its `ssh-proxy`) reads to find its gateway registration and mTLS files. */
const OPENSHELL_ENV_KEYS = [
  'XDG_CONFIG_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  'OPENSHELL_WORKSPACE',
  'OPENSHELL_GATEWAY',
  'OPENSHELL_GATEWAY_ENDPOINT',
  'OPENSHELL_SANDBOX_POLICY',
] as const

const LOWERCASE_LABEL = /^[a-z0-9-]+$/

/** A DNS-style label: lowercase letters, digits and hyphens, at most `maxLength`, no edge hyphen. */
function isLowercaseLabel(value: string, maxLength: number): boolean {
  return (
    value.length <= maxLength &&
    LOWERCASE_LABEL.test(value) &&
    !value.startsWith('-') &&
    !value.endsWith('-')
  )
}

/** OpenShell's sandbox-name contract: a label of at most 63 characters. */
function isSandboxName(value: string): boolean {
  return isLowercaseLabel(value, 63)
}

/** OpenShell's workspace-name contract: 1 to 19 lowercase letters or digits, single inner hyphens. */
function isWorkspaceName(value: string): boolean {
  return isLowercaseLabel(value, 19) && !value.includes('--')
}
const PLAIN_ARGUMENT = /^[^\s-][^\s]*$/

/** Where the sandbox lives and how it is created. Every field is checked by `validateOpenShellConfig`. */
export interface OpenShellTarget {
  /** The OpenShell sandbox name: lowercase letters, digits and inner hyphens, at most 63 characters. */
  readonly sandboxName: string
  /** The `openshell` binary. Default `openshell` on `PATH`. */
  readonly openshellBin?: string
  /** A registered gateway name, passed as `--gateway`. Default: the CLI's active gateway. */
  readonly gateway?: string
  /** A gateway endpoint, passed as `--gateway-endpoint` and to the SSH proxy as `--server`. */
  readonly gatewayEndpoint?: string
  /** An existing OpenShell workspace, passed as `--workspace`. Default: the CLI's own selection. */
  readonly workspace?: string
  /** The sandbox source for first creation, passed as `--from`. Default: OpenShell's base image. */
  readonly from?: string
  /** Absolute path of an OpenShell policy YAML file on this machine, passed as `--policy`. */
  readonly policy?: string
  /** OpenShell credential providers attached at creation, one `--provider` each. */
  readonly providers?: readonly string[]
  /** Request GPU resources at creation (`--gpu`). Default false. */
  readonly gpu?: boolean
  /**
   * Let OpenShell create missing providers from credentials in this process's environment
   * (`--auto-providers`). Default false (`--no-auto-providers`): only then is the CLI started with
   * the whole environment; otherwise it gets `PATH`, `HOME`, the user names, the agent socket and
   * the `XDG_*` and `OPENSHELL_*` variables it reads, and no credential.
   */
  readonly autoProviders?: boolean
  /** Absolute POSIX directory inside the sandbox where commands run. Default `/sandbox`. */
  readonly remoteWorkDir?: string
  /** Deadline of each `openshell` call. Default 120 s; creation always gets at least 300 s. */
  readonly cliTimeoutMs?: number
  /** How long a created sandbox may take to report the `Ready` phase. Default 120 s. */
  readonly readyTimeoutMs?: number
  /** The `ssh` binary. Default `ssh` on `PATH`. */
  readonly sshBin?: string
}

/** Configuration for {@link OpenShellSandbox}. `workDir` and `env` do not apply: the sandbox's are OpenShell's. */
export interface OpenShellSandboxConfig
  extends OpenShellTarget, Omit<SandboxConfig, 'workDir' | 'env'> {
  /** Replaces `child_process.spawn` for both `openshell` and `ssh` (tests). */
  readonly spawn?: SshSpawn
  /**
   * Absolute local directory copied into the remote directory on first use, while that directory is
   * still empty ({@link seedRemoteWorkspace}). After that the remote copy is the workspace. Absent:
   * nothing is copied. Cannot be combined with `mirrorFrom`.
   */
  readonly seedFrom?: string
  /**
   * Absolute local directory kept as the source of truth (OpenClaw's `mirror` mode): copied into the
   * remote directory before every command and reconciled back after it ({@link WorkspaceMirror}).
   * The remote directory's own contents are replaced at each command. Cannot be combined with `seedFrom`.
   */
  readonly mirrorFrom?: string
  /** Largest workspace a mirrored command copies in either direction. Default 256 MiB. */
  readonly mirrorMaxBytes?: number
  /**
   * What a mirrored command does when the copy back finds paths both sides changed (the host
   * version is kept either way). `throw` (the default, as OpenClaw does) rejects with
   * {@link WorkspaceMirrorConflictError} carrying the command's result; `report` returns that
   * result with the conflict appended to `stderr`, so a caller that only reads results, such as a
   * shell tool, still sees the command's output.
   */
  readonly mirrorConflicts?: 'throw' | 'report'
}

/** An `openshell` call failed or timed out. Carries `subcommand`, `exitCode` and `stderr`. */
export class OpenShellCommandError extends LoopZeroAgentError {
  override readonly name = 'OpenShellCommandError'
  override readonly code = 'sandbox_openshell_error' as const
  readonly subcommand: string
  readonly exitCode: number | null
  readonly stderr: string
  constructor(subcommand: string, exitCode: number | null, stderr: string, timedOut = false) {
    const how = timedOut ? 'timed out' : `failed with exit code ${String(exitCode)}`
    // not retryable as is: the same call against the same gateway state fails the same way
    super(`openshell ${subcommand} ${how}: ${stderr.trim() || 'no stderr'}`, {
      code: 'sandbox_openshell_error',
      isRetryable: false,
    })
    this.subcommand = subcommand
    this.exitCode = exitCode
    this.stderr = stderr
  }
}

function invalid(message: string): ConfigurationError {
  return new ConfigurationError(message, { code: 'invalid_openshell_sandbox_config' })
}

/**
 * Checks an {@link OpenShellTarget} before anything is spawned: names are plain values that cannot
 * be read as an option, the policy file is an absolute readable file, the remote directory is an
 * absolute POSIX path and the timeouts are positive. Throws `ConfigurationError` with code
 * `invalid_openshell_sandbox_config` naming the field.
 */
export function validateOpenShellConfig(target: OpenShellTarget): void {
  if (!isSandboxName(target.sandboxName)) {
    throw invalid(
      `OpenShell sandboxName must be lowercase letters, digits and inner hyphens (at most 63); got ${JSON.stringify(target.sandboxName)}`,
    )
  }
  if (target.workspace !== undefined && !isWorkspaceName(target.workspace)) {
    throw invalid(
      `OpenShell workspace must be 1 to 19 lowercase letters or digits with single inner hyphens; got ${JSON.stringify(target.workspace)}`,
    )
  }
  for (const [field, value] of [
    ['gateway', target.gateway],
    ['gatewayEndpoint', target.gatewayEndpoint],
    ['from', target.from],
    ...(target.providers ?? []).map((provider) => ['providers', provider] as const),
  ] as const) {
    if (value !== undefined && !PLAIN_ARGUMENT.test(value)) {
      throw invalid(
        `OpenShell ${field} must be a value without spaces that does not start with "-"; got ${JSON.stringify(value)}`,
      )
    }
  }
  if (target.policy !== undefined) assertReadablePolicy(target.policy)
  const remote = target.remoteWorkDir ?? DEFAULT_OPENSHELL_REMOTE_DIR
  if (!remote.startsWith('/') || /[\r\n\0]/.test(remote)) {
    throw invalid(
      `OpenShell remoteWorkDir must be an absolute POSIX path; got ${JSON.stringify(remote)}`,
    )
  }
  for (const [field, value] of [
    ['cliTimeoutMs', target.cliTimeoutMs],
    ['readyTimeoutMs', target.readyTimeoutMs],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
      throw invalid(`OpenShell ${field} must be a positive integer; got ${String(value)}`)
    }
  }
}

function validateWorkspaceMode(config: OpenShellSandboxConfig): void {
  if (config.seedFrom !== undefined && config.mirrorFrom !== undefined) {
    throw invalid(
      'OpenShell seedFrom (remote workspace) and mirrorFrom (mirrored workspace) cannot both be set',
    )
  }
  if (config.mirrorFrom !== undefined && !isAbsolute(config.mirrorFrom)) {
    throw invalid(
      `OpenShell mirrorFrom must be an absolute directory; got ${JSON.stringify(config.mirrorFrom)}`,
    )
  }
  const max = config.mirrorMaxBytes
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
    throw invalid(`OpenShell mirrorMaxBytes must be a positive integer; got ${String(max)}`)
  }
  const conflicts: unknown = config.mirrorConflicts
  if (conflicts !== undefined && conflicts !== 'throw' && conflicts !== 'report') {
    throw invalid(
      `OpenShell mirrorConflicts must be throw or report; got ${JSON.stringify(conflicts)}`,
    )
  }
}

function assertReadablePolicy(path: string): void {
  if (!isAbsolute(path))
    throw invalid(`OpenShell policy must be an absolute path; got ${JSON.stringify(path)}`)
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own policy setting, checked before the CLI is given it
    if (!statSync(path).isFile()) throw invalid(`OpenShell policy ${path} is not a regular file`)
    accessSync(path, constants.R_OK)
  } catch (error) {
    if (error instanceof ConfigurationError) throw error
    throw invalid(
      `OpenShell policy ${path} is not readable: ${(error as NodeJS.ErrnoException).code ?? String(error)}`,
    )
  }
}

/** The CLI's global flags, which every `openshell` call carries. */
export function openShellGlobalArgs(target: OpenShellTarget): string[] {
  return [
    ...(target.gateway === undefined ? [] : ['--gateway', target.gateway]),
    ...(target.gatewayEndpoint === undefined ? [] : ['--gateway-endpoint', target.gatewayEndpoint]),
    ...(target.workspace === undefined ? [] : ['--workspace', target.workspace]),
  ]
}

/**
 * The `sandbox create` arguments OpenClaw's plugin sends, with a detached `sleep infinity` as the
 * sandbox's main process. `openShellGlobalArgs` precede them on the command line.
 */
export function openShellCreateArgs(target: OpenShellTarget): string[] {
  return [
    'sandbox',
    'create',
    '--name',
    target.sandboxName,
    ...(target.from === undefined ? [] : ['--from', target.from]),
    ...(target.policy === undefined ? [] : ['--policy', target.policy]),
    ...(target.gpu === true ? ['--gpu'] : []),
    target.autoProviders === true ? '--auto-providers' : '--no-auto-providers',
    ...[...new Set(target.providers ?? [])].flatMap((provider) => ['--provider', provider]),
    '--detach',
    '--',
    'sleep',
    'infinity',
  ]
}

/** The `phase` of `sandbox get --output json`, or undefined when the output carries none. */
export function parseOpenShellPhase(stdout: string): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  const phase = (parsed as { phase?: unknown }).phase
  return typeof phase === 'string' && phase !== '' ? phase : undefined
}

/** Whether `sandbox get` failed because the sandbox does not exist (OpenShell's gRPC NOT_FOUND text). */
export function isOpenShellSandboxMissing(stderr: string): boolean {
  return /\bsandbox not found\b/i.test(stderr)
}

/**
 * The SSH configuration `sandbox ssh-config` printed, with the gateway endpoint handed to the proxy
 * as `--server` when one is configured (the CLI's printed proxy line does not carry it), and the
 * `Host` alias it declares.
 */
export function prepareOpenShellSshConfig(
  configText: string,
  gatewayEndpoint?: string,
): { readonly configText: string; readonly host: string } {
  const lines = configText.split('\n')
  const host = lines
    .map(directiveOf)
    .find((d) => d?.keyword === 'host' && !d.value.includes(' '))?.value
  if (host === undefined || host === '*') {
    throw new OpenShellCommandError(
      'sandbox ssh-config',
      0,
      'the printed configuration declares no Host',
    )
  }
  if (!lines.some((line) => directiveOf(line)?.keyword === 'proxycommand')) {
    throw new OpenShellCommandError(
      'sandbox ssh-config',
      0,
      'the printed configuration has no ProxyCommand',
    )
  }
  const endpoint = gatewayEndpoint?.trim()
  const text =
    endpoint === undefined || endpoint === ''
      ? configText
      : lines.map((line) => withServerFlag(line, endpoint)).join('\n')
  return { configText: text, host }
}

/** One `Keyword value` line of an ssh configuration, the keyword lowercased; `undefined` for anything else. */
function directiveOf(
  line: string,
): { readonly keyword: string; readonly value: string } | undefined {
  const trimmed = line.trim()
  const gap = trimmed.search(/\s/)
  if (gap <= 0) return undefined
  const value = trimmed.slice(gap).trim()
  return value === '' ? undefined : { keyword: trimmed.slice(0, gap).toLowerCase(), value }
}

/** `line` with `--server <endpoint>` appended when it is the `openshell ssh-proxy` ProxyCommand and names no endpoint yet. */
function withServerFlag(line: string, endpoint: string): string {
  const directive = directiveOf(line)
  if (directive?.keyword !== 'proxycommand' || !directive.value.includes('ssh-proxy')) return line
  const words = directive.value.split(/\s+/)
  const named = words.some((word) =>
    ['--server', '--gateway-endpoint'].includes(word.split('=')[0] ?? ''),
  )
  return named ? line : `${line.trimEnd()} --server ${shellEscapePosix(endpoint)}`
}

/** The `ssh` argv (without the binary) that runs `remoteCommand` through the printed configuration. */
export function buildOpenShellSshArgs(
  configFile: string,
  host: string,
  remoteCommand: string,
): string[] {
  return [
    '-F',
    configFile,
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ClearAllForwardings=yes',
    '--',
    host,
    remoteCommand,
  ]
}

/** Result of looking for the `openshell` CLI and its gateway. Never throws. */
export type OpenShellProbe =
  | { readonly ok: true; readonly version: string }
  | { readonly ok: false; readonly reason: string }

/** What {@link probeOpenShell} runs; a test passes its own. */
export type OpenShellProbeSpawn = (
  bin: string,
  args: readonly string[],
) => {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

function realProbe(bin: string, args: readonly string[]): ReturnType<OpenShellProbeSpawn> {
  const result = spawnSync(bin, [...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: restrictedCliEnv(),
  })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Whether the CLI runs (`openshell --version`) and its gateway answers (`sandbox list` with the
 * configured gateway flags), synchronously, so a product can refuse to start before it builds the
 * backend. The reason quotes the CLI's stderr.
 */
export function probeOpenShell(
  target: OpenShellTarget,
  probe: OpenShellProbeSpawn = realProbe,
): OpenShellProbe {
  try {
    validateOpenShellConfig(target)
  } catch (error) {
    return { ok: false, reason: (error as Error).message }
  }
  const bin = target.openshellBin ?? 'openshell'
  const version = probe(bin, ['--version'])
  if (version.error !== undefined) {
    const code = (version.error as NodeJS.ErrnoException).code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? `${bin} was not found on PATH`
          : `${bin} --version failed: ${version.error.message}`,
    }
  }
  if (version.status !== 0) {
    return {
      ok: false,
      reason: `${bin} --version exited with ${String(version.status)}: ${version.stderr.trim()}`,
    }
  }
  const list = probe(bin, [...openShellGlobalArgs(target), 'sandbox', 'list'])
  if (list.error !== undefined || list.status !== 0) {
    const detail = list.error?.message ?? (list.stderr.trim() || `exit ${String(list.status)}`)
    return {
      ok: false,
      reason: `the OpenShell gateway did not answer \`${bin} sandbox list\`: ${detail}`,
    }
  }
  return { ok: true, version: version.stdout.trim() }
}

/** The CLI's environment without the caller's secrets: what it needs to find its gateway and config. */
function restrictedCliEnv(): NodeJS.ProcessEnv {
  return clientEnv(OPENSHELL_ENV_KEYS)
}

interface PreparedSsh {
  readonly dir: string
  readonly file: string
  readonly host: string
}

/**
 * Sandbox backend that runs each command in an OpenShell-managed sandbox. It is also the
 * {@link RemoteShellChannel} an `SshFilesystem` takes, so the file tools act on the same directory.
 */
export class OpenShellSandbox extends SandboxBackend implements RemoteShellChannel {
  /** The sandbox's egress is OpenShell's policy, which this backend does not read. */
  override readonly networkPolicy: SandboxNetworkPolicy = { mode: 'unrestricted' }
  private readonly target: Required<
    Pick<OpenShellTarget, 'sandboxName' | 'openshellBin' | 'remoteWorkDir' | 'sshBin'>
  > &
    OpenShellTarget
  private readonly spawnClient: SshSpawn | undefined
  private ready: Promise<PreparedSsh> | undefined
  /** The absolute directory in the sandbox where commands run. */
  readonly remoteWorkDir: string
  private readonly seedFrom: string | undefined
  private readonly mirror: WorkspaceMirror | undefined
  private readonly reportConflicts: boolean

  constructor(config: OpenShellSandboxConfig) {
    validateOpenShellConfig(config)
    validateWorkspaceMode(config)
    const remoteWorkDir = posix.normalize(config.remoteWorkDir ?? DEFAULT_OPENSHELL_REMOTE_DIR)
    super({
      workDir: remoteWorkDir,
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.maxOutputBytes === undefined ? {} : { maxOutputBytes: config.maxOutputBytes }),
    })
    const { spawn: spawnClient, ...target } = config
    this.target = {
      ...target,
      openshellBin: config.openshellBin ?? 'openshell',
      sshBin: config.sshBin ?? 'ssh',
      remoteWorkDir,
    }
    this.spawnClient = spawnClient
    this.remoteWorkDir = remoteWorkDir
    this.seedFrom = config.seedFrom
    this.reportConflicts = config.mirrorConflicts === 'report'
    this.mirror =
      config.mirrorFrom === undefined
        ? undefined
        : new WorkspaceMirror({
            channel: this,
            localDir: config.mirrorFrom,
            ...(config.mirrorMaxBytes === undefined ? {} : { maxBytes: config.mirrorMaxBytes }),
          })
  }

  /** The local directory mirrored around each command (`mirrorFrom`), or undefined when the remote copy is the workspace. */
  get mirrorDir(): string | undefined {
    return this.mirror?.localDir
  }

  /** Runs `script` in the sandbox under `sh -c`, `args` as `$1`, `$2`, ...; creates the sandbox first when needed. */
  async runShellScript(
    script: string,
    args: readonly string[],
    opts: RemoteShellRunOptions,
  ): Promise<SshRunResult> {
    return this.scriptOver(await this.prepared(), script, args, opts)
  }

  /** `openshell:<sandbox>:<dir>`, plus the gateway when one is named. Carries no secret. */
  describe(): string {
    const gateway = this.target.gateway === undefined ? '' : `@${this.target.gateway}`
    return `openshell${gateway}:${this.target.sandboxName}:${this.target.remoteWorkDir}`
  }

  /**
   * Makes sure the sandbox exists and is `Ready`, creating it when OpenShell reports it missing, and
   * fetches its SSH configuration. Runs once per instance; a failure is not cached. Every command
   * calls it, so calling it first only moves the wait.
   */
  async ensureReady(): Promise<void> {
    await this.prepared()
  }

  /**
   * Runs `command` in the remote directory. With `mirrorFrom`, the local directory is uploaded first
   * and the sandbox's changes copied back after; a path both sides changed keeps the host version
   * and throws `WorkspaceMirrorConflictError` carrying the command's result, or with
   * `mirrorConflicts: 'report'` returns that result with the conflict appended to `stderr`.
   */
  async execute(command: string, opts?: { timeoutMs?: number }): Promise<ExecuteResult> {
    const ssh = await this.prepared()
    return this.mirrored(async () =>
      this.toResult(
        await this.runSsh(ssh, remoteExecCommand(this.target.remoteWorkDir, command), {
          timeoutMs: this.timeoutOf(opts),
        }),
      ),
    )
  }

  override async executeStreaming(
    command: string,
    opts?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    if (opts?.signal?.aborted === true)
      return { stdout: '', stderr: '', exitCode: ABORTED_EXIT_CODE, timedOut: false }
    const ssh = await this.prepared()
    return this.mirrored(async () =>
      this.toResult(
        await this.runSsh(ssh, remoteExecCommand(this.target.remoteWorkDir, command), {
          timeoutMs: this.timeoutOf(opts),
          ...(opts?.onStdoutLine === undefined ? {} : { onStdoutLine: opts.onStdoutLine }),
          ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
        }),
      ),
    )
  }

  private async mirrored(run: () => Promise<ExecuteResult>): Promise<ExecuteResult> {
    if (this.mirror === undefined) return run()
    const { value, conflicts } = await this.mirror.around(run)
    if (conflicts.length === 0) return value
    const error = new WorkspaceMirrorConflictError(conflicts, { result: value })
    if (!this.reportConflicts) throw error
    const separator = value.stderr === '' || value.stderr.endsWith('\n') ? '' : '\n'
    return { ...value, stderr: `${value.stderr}${separator}${error.message}\n` }
  }

  /**
   * Writes `content` to `path` in the sandbox; a relative path resolves against the remote directory,
   * and a path outside it is refused. With `mirrorFrom` the file is written into the local directory,
   * the source of truth, and reaches the sandbox with the next command.
   */
  async uploadFile(path: string, content: string | Buffer): Promise<void> {
    const root = this.target.remoteWorkDir
    const target = path.startsWith('/') ? posix.normalize(path) : posix.normalize(`${root}/${path}`)
    if (target !== root && !target.startsWith(`${root === '/' ? '' : root}/`)) {
      throw new SandboxSecurityError(
        `uploadFile path escapes the OpenShell working directory ${root}: ${path}`,
      )
    }
    if (this.mirror !== undefined) {
      const local = join(this.mirror.localDir, posix.relative(root, target))
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path checked to stay under the mirrored directory
      await mkdir(dirname(local), { recursive: true })
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path checked to stay under the mirrored directory
      await writeFile(local, content)
      return
    }
    const ssh = await this.prepared()
    const r = await this.runSsh(ssh, remoteUploadCommand(root, target), {
      timeoutMs: this.timeoutOf(undefined),
      input: content,
    })
    if (r.timedOut) throw new Error(`uploadFile to ${this.describe()} timed out: ${target}`)
    if (r.code !== 0) {
      throw new Error(
        `uploadFile to ${this.describe()} failed (exit ${String(r.code)}): ${r.stderr.trim() || 'no stderr'}`,
      )
    }
  }

  /** Deletes the sandbox (`sandbox delete`), its files with it. A sandbox OpenShell no longer knows is not an error. */
  async remove(): Promise<void> {
    await this.dispose()
    const r = await this.cli(['sandbox', 'delete', this.target.sandboxName])
    if (r.code !== 0 && !isOpenShellSandboxMissing(r.stderr)) {
      throw new OpenShellCommandError('sandbox delete', r.code, r.stderr, r.timedOut)
    }
  }

  /** Removes the private SSH configuration this instance wrote. The sandbox itself is kept. */
  override async dispose(): Promise<void> {
    const ready = this.ready
    this.ready = undefined
    if (ready === undefined) return
    const ssh = await ready.catch(() => undefined)
    // A preparation that failed wrote nothing that survives it, and its error went to its caller.
    if (ssh !== undefined) rmSync(ssh.dir, { recursive: true, force: true })
  }

  private prepared(): Promise<PreparedSsh> {
    if (this.ready === undefined) {
      const attempt = this.prepare()
      this.ready = attempt
      attempt.catch(() => {
        if (this.ready === attempt) this.ready = undefined
      })
    }
    return this.ready
  }

  private async prepare(): Promise<PreparedSsh> {
    const name = this.target.sandboxName
    const got = await this.cli(['sandbox', 'get', name, '--output', 'json'])
    if (got.code !== 0) {
      if (got.timedOut || !isOpenShellSandboxMissing(got.stderr)) {
        throw new OpenShellCommandError('sandbox get', got.code, got.stderr, got.timedOut)
      }
      const created = await this.cli(openShellCreateArgs(this.target), {
        timeoutMs: Math.max(
          this.target.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
          MIN_CREATE_TIMEOUT_MS,
        ),
      })
      if (created.code !== 0)
        throw new OpenShellCommandError(
          'sandbox create',
          created.code,
          created.stderr,
          created.timedOut,
        )
    }
    await this.waitUntilReady(got.code === 0 ? parseOpenShellPhase(got.stdout) : undefined)
    const printed = await this.cli(['sandbox', 'ssh-config', name])
    if (printed.code !== 0)
      throw new OpenShellCommandError(
        'sandbox ssh-config',
        printed.code,
        printed.stderr,
        printed.timedOut,
      )
    const { configText, host } = prepareOpenShellSshConfig(
      printed.stdout,
      this.target.gatewayEndpoint,
    )
    const dir = mkdtempSync(join(tmpdir(), 'loopzero-openshell-'))
    const file = join(dir, 'ssh_config')
    writeFileSync(file, configText, { mode: 0o600, flag: 'wx' })
    const ssh = { dir, file, host }
    const enter = await this.runSsh(
      ssh,
      `mkdir -p -- ${shellEscapePosix(this.target.remoteWorkDir)}`,
      {
        timeoutMs: this.target.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
        input: '',
      },
    )
    if (enter.code !== 0) {
      rmSync(dir, { recursive: true, force: true })
      throw new SandboxNotAvailableError(
        `OpenShell sandbox ${name} cannot create ${this.target.remoteWorkDir} (exit ${String(exitCodeOf(enter))}): ${enter.stderr.trim() || 'no stderr'}`,
      )
    }
    if (this.seedFrom !== undefined) {
      const channel: RemoteShellChannel = {
        remoteWorkDir: this.remoteWorkDir,
        describe: () => this.describe(),
        runShellScript: (script, args, opts) => this.scriptOver(ssh, script, args, opts),
      }
      try {
        await seedRemoteWorkspace(channel, this.seedFrom)
      } catch (error) {
        rmSync(dir, { recursive: true, force: true })
        throw error
      }
    }
    return ssh
  }

  private scriptOver(
    ssh: PreparedSsh,
    script: string,
    args: readonly string[],
    opts: RemoteShellRunOptions,
  ): Promise<SshRunResult> {
    const command = [
      'sh -c',
      shellEscapePosix(script),
      'loopzero-openshell',
      ...args.map(shellEscapePosix),
    ].join(' ')
    return this.runSsh(ssh, command, {
      timeoutMs: opts.timeoutMs,
      maxOutputBytes: opts.maxOutputBytes,
      input: opts.input ?? '',
    })
  }

  private async waitUntilReady(initialPhase: string | undefined): Promise<void> {
    if (initialPhase === 'Ready') return
    const deadline = Date.now() + (this.target.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS)
    let phase = initialPhase
    for (;;) {
      const got = await this.cli(['sandbox', 'get', this.target.sandboxName, '--output', 'json'])
      if (got.code !== 0)
        throw new OpenShellCommandError('sandbox get', got.code, got.stderr, got.timedOut)
      phase = parseOpenShellPhase(got.stdout)
      if (phase === 'Ready') return
      if (phase === 'Error' || Date.now() >= deadline) {
        throw new SandboxNotAvailableError(
          `OpenShell sandbox ${this.target.sandboxName} is not Ready (phase ${phase ?? 'unknown'}); run \`openshell sandbox get ${this.target.sandboxName}\` for details`,
        )
      }
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
  }

  private cli(
    args: readonly string[],
    opts: { readonly timeoutMs?: number } = {},
  ): Promise<SshRunResult> {
    return runRemoteChannel(
      {
        bin: this.target.openshellBin,
        args: [...openShellGlobalArgs(this.target), ...args],
        env: this.target.autoProviders === true ? { ...process.env } : restrictedCliEnv(),
      },
      {
        timeoutMs: opts.timeoutMs ?? this.target.cliTimeoutMs ?? DEFAULT_CLI_TIMEOUT_MS,
        maxOutputBytes: CLI_OUTPUT_LIMIT,
        input: '',
      },
      this.spawnClient ?? spawn,
    )
  }

  private runSsh(
    ssh: PreparedSsh,
    remoteCommand: string,
    opts: {
      timeoutMs: number
      maxOutputBytes?: number
      input?: string | Buffer
      onStdoutLine?: (line: string) => void
      signal?: AbortSignal
    },
  ): Promise<SshRunResult> {
    return runRemoteChannel(
      {
        bin: this.target.sshBin,
        args: buildOpenShellSshArgs(ssh.file, ssh.host, remoteCommand),
        // The proxy is `openshell ssh-proxy`: it needs the CLI's configuration, never a credential.
        env: clientEnv(OPENSHELL_ENV_KEYS),
      },
      {
        ...opts,
        maxOutputBytes: opts.maxOutputBytes ?? this.config.maxOutputBytes ?? 5 * 1024 * 1024,
      },
      this.spawnClient ?? spawn,
    )
  }

  private timeoutOf(opts: { timeoutMs?: number } | undefined): number {
    return opts?.timeoutMs ?? this.config.timeoutMs ?? 30_000
  }

  private toResult(r: SshRunResult): ExecuteResult {
    return {
      stdout: this.truncateOutput(r.stdout),
      stderr: this.truncateOutput(r.stderr),
      exitCode: exitCodeOf(r),
      timedOut: r.timedOut,
    }
  }
}
