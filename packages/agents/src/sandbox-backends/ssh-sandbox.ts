/**
 * `SshSandbox`: a `SandboxBackend` whose commands run on another host over OpenSSH, in a working
 * directory on that host.
 *
 * What it isolates is the local machine. A command reaches the remote host with the remote user's
 * permissions and nothing more is confined there: the remote host is the sandbox. Host key checking
 * is always on (`StrictHostKeyChecking=yes`, no option turns it off), authentication is key-only
 * (`BatchMode=yes`, `IdentitiesOnly=yes`), and no agent, X11 or port forwarding is opened.
 *
 * Unlike the SDK's backends, `exitCode` is the remote command's own exit status, not the coarse
 * `0`/`1`. Two values are reserved by this backend: `124` with `timedOut: true` when the deadline
 * killed the command, and `255`, which OpenSSH itself uses when the connection, the authentication
 * or the host key check failed (`stderr` then carries OpenSSH's reason). A remote command that
 * exits 255 on its own is indistinguishable from that; `probeSshTarget` tells the two apart before a
 * caller depends on the backend.
 *
 * A timeout or an abort kills the remote process group, not only the local `ssh` client. sshd starts
 * every command as the leader of a new session, so the remote wrapper (`REMOTE_EXEC_SCRIPT`) watches
 * the channel's stdin and signals its own process group (TERM, then KILL two seconds later) the
 * moment the channel closes. Killing the local client closes it.
 *
 * @public
 */

import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, posix } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import {
  SandboxBackend,
  SandboxNotAvailableError,
  SandboxSecurityError,
  shellEscapePosix,
} from 'loopzero-sdk/sandbox'
import type { ExecuteResult, SandboxConfig, SandboxNetworkPolicy } from 'loopzero-sdk/sandbox'

/** Exit status OpenSSH uses for its own failures (connection, authentication, host key). */
export const SSH_FAILURE_EXIT_CODE = 255

/** Exit status `execute` reports when the deadline killed the command. */
const TIMEOUT_EXIT_CODE = 124

/** Exit status `executeStreaming` reports when its `signal` aborted the command. */
export const ABORTED_EXIT_CODE = 130

/** Exit status the remote wrapper uses when the working directory cannot be entered. */
export const REMOTE_WORKDIR_EXIT_CODE = 125

const DEFAULT_PORT = 22
const DEFAULT_CONNECT_TIMEOUT_SECONDS = 10
const DEFAULT_PROBE_TIMEOUT_MS = 20_000

/** The only variables the local `ssh` client is started with; `SendEnv` can therefore send no secret. */
const CLIENT_ENV_KEYS = ['HOME', 'PATH', 'USER', 'LOGNAME', 'SSH_AUTH_SOCK'] as const

/**
 * Every variable a local client may be started with: `CLIENT_ENV_KEYS`, then the ones the
 * `openshell` CLI (and its `ssh-proxy`) reads to find its gateway registration and mTLS files. A
 * caller asks for the extra ones by name, and a name outside this list does not type-check, so the
 * closed environment list in the README (checked by `scripts/check-env-verdicts.mjs`) can account
 * for every read.
 */
const FORWARDABLE_ENV_KEYS = [
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME',
  'XDG_STATE_HOME',
  'XDG_RUNTIME_DIR',
  'OPENSHELL_WORKSPACE',
  'OPENSHELL_GATEWAY',
  'OPENSHELL_GATEWAY_ENDPOINT',
  'OPENSHELL_SANDBOX_POLICY',
] as const

/** A variable `clientEnv` can forward. */
export type ForwardableEnvKey = (typeof FORWARDABLE_ENV_KEYS)[number]

/** Enters `$1`, or exits with `REMOTE_WORKDIR_EXIT_CODE` and a message on stderr. */
const REMOTE_ENTER_SCRIPT = `cd -- "$1" || { echo "loopzero-ssh: cannot enter the remote working directory $1" >&2; exit ${String(REMOTE_WORKDIR_EXIT_CODE)}; }`

/**
 * Runs `$2` in `$1` with stdin closed, while a watcher reads the channel's stdin (fd 3): when the
 * channel closes (the local client was killed) the watcher signals the whole process group. The
 * watcher ignores TERM so it survives its own group signal long enough to send KILL. On a normal
 * exit the wrapper kills the watcher and exits with the command's status.
 *
 * Some sandboxes refuse a signal to a process group (`kill 0` fails with EPERM inside an OpenShell
 * sandbox, observed with OpenShell 0.1.11). There the watcher reads the command's process tree from
 * `/proc/<pid>/task/<pid>/children` and signals each process by id instead: TERM, then KILL to the
 * same ids two seconds later. A process the command starts after that walk is not reached.
 */
export const REMOTE_EXEC_SCRIPT = [
  REMOTE_ENTER_SCRIPT,
  'tree() { echo "$1"; for c in $(cat "/proc/$1/task/$1/children" 2>/dev/null); do tree "$c"; done; }',
  'exec 3<&0',
  'sh -c "$2" </dev/null &',
  'cmd=$!',
  '( trap \'\' TERM; while IFS= read -r _ <&3; do :; done; if kill -TERM 0 2>/dev/null; then sleep 2; kill -KILL 0; else t=$(tree "$cmd"); kill -TERM $t 2>/dev/null; sleep 2; kill -KILL $t 2>/dev/null; fi ) &',
  'watch=$!',
  'wait "$cmd"',
  'rc=$?',
  'kill -KILL "$watch" 2>/dev/null',
  'exit "$rc"',
].join('\n')

/** Writes stdin to `$2` (absolute), creating its directory; `$1` is the working directory. */
const REMOTE_UPLOAD_SCRIPT = [
  REMOTE_ENTER_SCRIPT,
  'mkdir -p -- "$(dirname -- "$2")" && cat > "$2"',
].join('\n')

/** Where and as whom commands run. Every field is validated by `validateSshTarget`. */
export interface SshTarget {
  /** Host name or address. Must not start with `-` and must not contain whitespace. */
  readonly host: string
  /** Remote user name. */
  readonly user: string
  /** TCP port. Default 22. */
  readonly port?: number
  /** Absolute path of the private key file on this machine. Its content is never read by this module. */
  readonly identityFile: string
  /** Absolute POSIX path of the working directory on the remote host. It must already exist. */
  readonly remoteWorkDir: string
  /**
   * Absolute path of a `known_hosts` file to check the host key against, in place of the user's own.
   * The host must be in it: checking is never relaxed.
   */
  readonly knownHostsFile?: string
  /** Seconds OpenSSH waits for the TCP connection. Default 10. */
  readonly connectTimeoutSeconds?: number
  /** The `ssh` binary. Default `ssh` on `PATH`. */
  readonly sshBin?: string
}

/** The spawn function `SshSandbox` starts `ssh` with; a test passes its own. */
export type SshSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess

/** Configuration for {@link SshSandbox}. `workDir` and `env` do not apply: the remote directory and environment are the remote host's. */
export interface SshSandboxConfig extends SshTarget, Omit<SandboxConfig, 'workDir' | 'env'> {
  /** Replaces `child_process.spawn` (tests). */
  readonly spawn?: SshSpawn
}

const HOST_PATTERN = /^[A-Za-z0-9._:[\]%-]+$/
const USER_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/

function invalid(message: string): ConfigurationError {
  return new ConfigurationError(message, { code: 'invalid_ssh_sandbox_config' })
}

/**
 * Checks an {@link SshTarget} before anything is spawned: the host and user are plain names that
 * cannot be read as an option, the port is in range, both paths are absolute, and the key file (and
 * the `known_hosts` file, when named) is a readable regular file. Throws `ConfigurationError` with
 * code `invalid_ssh_sandbox_config` naming the field; the message never carries a file's content.
 */
export function validateSshTarget(target: SshTarget): void {
  if (target.host === '' || target.host.startsWith('-') || !HOST_PATTERN.test(target.host)) {
    throw invalid(
      `SSH sandbox host must be a host name or address without spaces and not starting with "-"; got ${JSON.stringify(target.host)}`,
    )
  }
  if (!USER_PATTERN.test(target.user)) {
    throw invalid(
      `SSH sandbox user must be a plain user name (letters, digits, ".", "_", "-", not starting with "-"); got ${JSON.stringify(target.user)}`,
    )
  }
  assertNumbers(target)
  if (!target.remoteWorkDir.startsWith('/') || /[\r\n\0]/.test(target.remoteWorkDir)) {
    throw invalid(
      `SSH sandbox remoteWorkDir must be an absolute POSIX path; got ${JSON.stringify(target.remoteWorkDir)}`,
    )
  }
  assertReadableFile('identityFile', target.identityFile)
  if (target.knownHostsFile !== undefined) {
    if (target.knownHostsFile.includes('"'))
      throw invalid('SSH sandbox knownHostsFile must not contain a double quote')
    assertReadableFile('knownHostsFile', target.knownHostsFile)
  }
}

function assertNumbers(target: SshTarget): void {
  const port = target.port ?? DEFAULT_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw invalid(`SSH sandbox port must be an integer from 1 to 65535; got ${String(target.port)}`)
  }
  const connectTimeout = target.connectTimeoutSeconds ?? DEFAULT_CONNECT_TIMEOUT_SECONDS
  if (!Number.isInteger(connectTimeout) || connectTimeout < 1) {
    throw invalid(
      `SSH sandbox connectTimeoutSeconds must be a positive integer; got ${String(target.connectTimeoutSeconds)}`,
    )
  }
}

function assertReadableFile(field: string, path: string): void {
  if (!isAbsolute(path))
    throw invalid(`SSH sandbox ${field} must be an absolute path; got ${JSON.stringify(path)}`)
  let isFile: boolean
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is the operator's own key setting, checked before ssh is given it
    isFile = statSync(path).isFile()
    accessSync(path, constants.R_OK)
  } catch (error) {
    throw invalid(
      `SSH sandbox ${field} ${path} is not readable: ${(error as NodeJS.ErrnoException).code ?? String(error)}`,
    )
  }
  if (!isFile) throw invalid(`SSH sandbox ${field} ${path} is not a regular file`)
}

/**
 * The `ssh` argv (without the binary) that runs `remoteCommand` on the target. Host key checking is
 * pinned on, authentication is key-only, and nothing is forwarded. `--` ends the options, so the host
 * can never be read as one.
 */
export function buildSshArgs(target: SshTarget, remoteCommand: string): string[] {
  return [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=yes',
    '-o',
    'UpdateHostKeys=no',
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'PasswordAuthentication=no',
    '-o',
    'KbdInteractiveAuthentication=no',
    '-o',
    'ForwardAgent=no',
    '-o',
    'ForwardX11=no',
    '-o',
    'ClearAllForwardings=yes',
    '-o',
    'LogLevel=ERROR',
    '-o',
    `ConnectTimeout=${String(target.connectTimeoutSeconds ?? DEFAULT_CONNECT_TIMEOUT_SECONDS)}`,
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    ...(target.knownHostsFile === undefined
      ? []
      : ['-o', `UserKnownHostsFile="${target.knownHostsFile}"`]),
    '-i',
    target.identityFile,
    '-p',
    String(target.port ?? DEFAULT_PORT),
    '-l',
    target.user,
    '--',
    target.host,
    remoteCommand,
  ]
}

/** The remote command line that runs `command` in `remoteWorkDir` under the kill-on-disconnect wrapper. */
export function remoteExecCommand(remoteWorkDir: string, command: string): string {
  return `sh -c ${shellEscapePosix(REMOTE_EXEC_SCRIPT)} loopzero-ssh ${shellEscapePosix(remoteWorkDir)} ${shellEscapePosix(command)}`
}

/** The remote command line that only enters `remoteWorkDir`, failing with `REMOTE_WORKDIR_EXIT_CODE`. */
function remoteEnterCommand(remoteWorkDir: string): string {
  return `sh -c ${shellEscapePosix(REMOTE_ENTER_SCRIPT)} loopzero-ssh ${shellEscapePosix(remoteWorkDir)}`
}

/** The remote command line that writes its stdin to `target`, creating the directory, from `remoteWorkDir`. */
export function remoteUploadCommand(remoteWorkDir: string, target: string): string {
  return `sh -c ${shellEscapePosix(REMOTE_UPLOAD_SCRIPT)} loopzero-ssh ${shellEscapePosix(remoteWorkDir)} ${shellEscapePosix(target)}`
}

/** The local client's environment: `CLIENT_ENV_KEYS` plus `extraKeys`, each only when set. */
export function clientEnv(extraKeys: readonly ForwardableEnvKey[] = []): NodeJS.ProcessEnv {
  const wanted = new Set<string>([...CLIENT_ENV_KEYS, ...extraKeys])
  const env: NodeJS.ProcessEnv = {}
  for (const key of FORWARDABLE_ENV_KEYS) {
    if (!wanted.has(key)) continue
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/** Result of looking for the `ssh` client. Detection never throws. */
export type SshDetection =
  | { readonly ok: true; readonly bin: string; readonly version: string }
  | { readonly ok: false; readonly reason: string }

/** Whether `sshBin -V` runs; OpenSSH prints its version on stderr. */
export function detectSsh(sshBin = 'ssh'): SshDetection {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- ssh is looked up on PATH unless the caller names the binary, as the user's shell would
  const result = spawnSync(sshBin, ['-V'], { encoding: 'utf8', timeout: 10_000, env: clientEnv() })
  if (result.error !== undefined) {
    const code = (result.error as NodeJS.ErrnoException).code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? `${sshBin} was not found on PATH`
          : `${sshBin} -V failed: ${result.error.message}`,
    }
  }
  if (result.status !== 0)
    return {
      ok: false,
      reason: `${sshBin} -V exited with ${String(result.status)}: ${result.stderr.trim()}`,
    }
  return {
    ok: true,
    bin: sshBin,
    version: (result.stderr.trim() || result.stdout.trim()).split('\n')[0] ?? '',
  }
}

/** Result of probing a target: the connection, the host key, the key and the remote directory. Never throws. */
export type SshProbe = { readonly ok: true } | { readonly ok: false; readonly reason: string }

/**
 * Connects once and enters the remote working directory, synchronously, so a caller can refuse to
 * start on a target it cannot use. The reason quotes OpenSSH's stderr (which names the failed step,
 * for example `Host key verification failed.`) and never a key.
 */
export function probeSshTarget(
  target: SshTarget,
  options: { readonly timeoutMs?: number } = {},
): SshProbe {
  try {
    validateSshTarget(target)
  } catch (error) {
    return { ok: false, reason: (error as Error).message }
  }
  const bin = target.sshBin ?? 'ssh'
  const result = spawnSync(
    bin,
    // Not `remoteExecCommand`: its kill-on-disconnect watcher reads the channel's stdin, which is
    // closed here, and would kill the probe as if the client had gone.
    buildSshArgs(target, remoteEnterCommand(target.remoteWorkDir)),
    {
      encoding: 'utf8',
      timeout: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
      env: clientEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const where = `${target.user}@${target.host}:${String(target.port ?? DEFAULT_PORT)}`
  if (result.error !== undefined)
    return { ok: false, reason: `ssh to ${where} could not run: ${result.error.message}` }
  if (result.status === 0) return { ok: true }
  const stderr = result.stderr.trim() || 'no stderr'
  if (result.status === REMOTE_WORKDIR_EXIT_CODE)
    return { ok: false, reason: `${where}: ${stderr}` }
  return {
    ok: false,
    reason: `ssh to ${where} failed (exit ${String(result.status ?? result.signal)}): ${stderr}`,
  }
}

/** What one `ssh` invocation is given. */
export interface SshRunOptions {
  readonly timeoutMs: number
  /** Cap on each captured stream; bytes past it are dropped (one extra byte is kept so truncation shows). */
  readonly maxOutputBytes: number
  /** Written to the remote stdin, which is then closed. Without it stdin stays open while the command runs. */
  readonly input?: string | Buffer
  readonly onStdoutLine?: (line: string) => void
  readonly signal?: AbortSignal
}

/** What one `ssh` invocation returned. `stdoutBytes` is the raw stdout, for binary content. */
export interface SshRunResult {
  readonly stdout: string
  readonly stdoutBytes: Buffer
  readonly stderr: string
  readonly code: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
}

/** Collects a stream's bytes up to `max` (plus one byte, so truncation stays detectable) and decodes once. */
class CappedBuffer {
  private readonly chunks: Buffer[] = []
  private size = 0
  constructor(private readonly max: number) {}
  push(chunk: Buffer): void {
    if (this.size > this.max) return
    this.chunks.push(chunk)
    this.size += chunk.length
  }
  bytes(): Buffer {
    return Buffer.concat(this.chunks)
  }
}

/** The protocol's exit code: 124 on timeout, 130 on abort, else the remote status (255 when ssh died without one). */
export function exitCodeOf(r: SshRunResult): number {
  if (r.timedOut) return TIMEOUT_EXIT_CODE
  if (r.aborted) return ABORTED_EXIT_CODE
  return r.code ?? SSH_FAILURE_EXIT_CODE
}

/** Sandbox backend that runs each command on a remote host over SSH. */
export class SshSandbox extends SandboxBackend {
  /** The remote host's own egress: this backend restricts nothing there. */
  override readonly networkPolicy: SandboxNetworkPolicy = { mode: 'unrestricted' }
  private readonly target: SshTarget
  private readonly spawnSsh: SshSpawn

  constructor(config: SshSandboxConfig) {
    validateSshTarget(config)
    super({
      workDir: config.remoteWorkDir,
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.maxOutputBytes === undefined ? {} : { maxOutputBytes: config.maxOutputBytes }),
    })
    this.target = normalizeSshTarget(config)
    this.spawnSsh = config.spawn ?? spawn
  }

  /** `user@host:port:dir`, for a start line. Carries no secret. */
  describe(): string {
    return describeSshTarget(this.target)
  }

  async execute(command: string, opts?: { timeoutMs?: number }): Promise<ExecuteResult> {
    return this.toResult(
      await this.run(remoteExecCommand(this.target.remoteWorkDir, command), {
        timeoutMs: this.timeoutOf(opts),
      }),
    )
  }

  override async executeStreaming(
    command: string,
    opts?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    if (opts?.signal?.aborted === true)
      return { stdout: '', stderr: '', exitCode: ABORTED_EXIT_CODE, timedOut: false }
    return this.toResult(
      await this.run(remoteExecCommand(this.target.remoteWorkDir, command), {
        timeoutMs: this.timeoutOf(opts),
        ...(opts?.onStdoutLine === undefined ? {} : { onStdoutLine: opts.onStdoutLine }),
        ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
      }),
    )
  }

  /** Writes `content` to `path` on the remote host; a relative path resolves against the remote working directory, and a path outside it is refused. */
  async uploadFile(path: string, content: string | Buffer): Promise<void> {
    const root = this.target.remoteWorkDir
    const target = path.startsWith('/') ? posix.normalize(path) : posix.normalize(`${root}/${path}`)
    if (target !== root && !target.startsWith(`${root === '/' ? '' : root}/`)) {
      throw new SandboxSecurityError(
        `uploadFile path escapes the remote working directory ${root}: ${path}`,
      )
    }
    const r = await this.run(remoteUploadCommand(root, target), {
      timeoutMs: this.timeoutOf(undefined),
      input: content,
    })
    if (r.timedOut) throw new Error(`uploadFile to ${this.describe()} timed out: ${target}`)
    if (r.code !== 0)
      throw new Error(
        `uploadFile to ${this.describe()} failed (exit ${String(r.code)}): ${r.stderr.trim() || 'no stderr'}`,
      )
  }

  private timeoutOf(opts: { timeoutMs?: number } | undefined): number {
    return opts?.timeoutMs ?? this.config.timeoutMs ?? 30_000
  }

  private run(
    remoteCommand: string,
    opts: Omit<SshRunOptions, 'maxOutputBytes'>,
  ): Promise<SshRunResult> {
    return runSsh(
      this.target,
      remoteCommand,
      { ...opts, maxOutputBytes: this.config.maxOutputBytes ?? 5 * 1024 * 1024 },
      this.spawnSsh,
    )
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

/**
 * Runs `remoteCommand` on `target` with one `ssh` client. Its stdin stays open until `input` is
 * written or the run ends, and a timeout or `signal` kills the client, which closes the channel.
 * A client that cannot be spawned rejects with `SandboxNotAvailableError`.
 */
export function runSsh(
  target: SshTarget,
  remoteCommand: string,
  opts: SshRunOptions,
  spawnSsh: SshSpawn = spawn,
): Promise<SshRunResult> {
  return runRemoteChannel(
    { bin: target.sshBin ?? 'ssh', args: buildSshArgs(target, remoteCommand), env: clientEnv() },
    opts,
    spawnSsh,
  )
}

/** One local client process that carries a remote command: its binary, argv and environment. */
export interface RemoteChannelCommand {
  readonly bin: string
  readonly args: readonly string[]
  readonly env: NodeJS.ProcessEnv
}

/**
 * Runs one local client (`ssh`, or a CLI that opens an SSH channel itself, such as `crabbox exec`)
 * with the semantics `SshSandbox` relies on: stdin stays open until `input` is written or the run
 * ends, a timeout or `signal` kills the client, which closes the channel, and each stream is capped.
 * A client that cannot be spawned rejects with `SandboxNotAvailableError` naming the binary.
 */
export function runRemoteChannel(
  command: RemoteChannelCommand,
  opts: SshRunOptions,
  spawnClient: SshSpawn = spawn,
): Promise<SshRunResult> {
  const max = opts.maxOutputBytes
  const bin = command.bin
  return new Promise<SshRunResult>((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawnClient(bin, command.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: command.env,
      })
    } catch (error) {
      reject(
        new SandboxNotAvailableError(`${bin} could not be started: ${(error as Error).message}`),
      )
      return
    }
    const stdout = new CappedBuffer(max)
    const stderr = new CappedBuffer(max)
    let pendingLine = ''
    let timedOut = false
    let aborted = false
    const stop = (): void => {
      // Killing the client closes the channel; the remote wrapper sees its stdin close and kills
      // the remote process group. Ending stdin here too covers a client that is slow to die.
      child.kill('SIGKILL')
      child.stdin?.destroy()
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, opts.timeoutMs)
    const onAbort = (): void => {
      aborted = true
      stop()
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk)
      if (opts.onStdoutLine === undefined) return
      pendingLine += chunk.toString('utf8')
      let newline = pendingLine.indexOf('\n')
      while (newline >= 0) {
        opts.onStdoutLine(pendingLine.slice(0, newline).replace(/\r$/, ''))
        pendingLine = pendingLine.slice(newline + 1)
        newline = pendingLine.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk)
    })
    const finish = (): void => {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
    }
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish()
      reject(
        new SandboxNotAvailableError(
          error.code === 'ENOENT'
            ? `${bin} could not be started: ${bin} was not found on PATH`
            : `${bin} could not be started: ${error.message}`,
        ),
      )
    })
    child.on('close', (code) => {
      finish()
      child.stdin?.destroy()
      if (opts.onStdoutLine !== undefined && pendingLine !== '')
        opts.onStdoutLine(pendingLine.replace(/\r$/, ''))
      const stdoutBytes = stdout.bytes()
      resolve({
        stdout: stdoutBytes.toString('utf8'),
        stdoutBytes,
        stderr: stderr.bytes().toString('utf8'),
        code,
        timedOut,
        aborted,
      })
    })
    // A write after the client died is reported by `close`, not by this stream.
    child.stdin?.on('error', () => undefined)
    // Batch commands keep stdin open: closing it is the signal that kills the remote process.
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })
}

/** `target` with every default filled in and the remote directory normalized. Validates it first. */
export function normalizeSshTarget(
  target: SshTarget,
): Required<Omit<SshTarget, 'knownHostsFile'>> & Pick<SshTarget, 'knownHostsFile'> {
  validateSshTarget(target)
  return {
    host: target.host,
    user: target.user,
    port: target.port ?? DEFAULT_PORT,
    identityFile: target.identityFile,
    remoteWorkDir: posix.normalize(target.remoteWorkDir),
    ...(target.knownHostsFile === undefined ? {} : { knownHostsFile: target.knownHostsFile }),
    connectTimeoutSeconds: target.connectTimeoutSeconds ?? DEFAULT_CONNECT_TIMEOUT_SECONDS,
    sshBin: target.sshBin ?? 'ssh',
  }
}

/** `user@host:port:dir`. Carries no secret. */
export function describeSshTarget(target: SshTarget): string {
  return `${target.user}@${target.host}:${String(target.port ?? DEFAULT_PORT)}:${target.remoteWorkDir}`
}
