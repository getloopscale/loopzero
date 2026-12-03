/**
 * `CrabboxSandbox`: a `SandboxBackend` whose commands run on a throwaway machine leased through the
 * Crabbox CLI (https://github.com/openclaw/crabbox, MIT, docs at https://crabbox.sh).
 *
 * Crabbox owns the provider account, the lease and the SSH access; this backend owns only the
 * command. It follows the protocol OpenClaw's Crabbox sandbox backend uses:
 *
 *   crabbox exec --check [--provider P]          JSON; both `execution` and `currentRepoStop` must be true
 *   crabbox warmup [--provider P] [--class C] --lease-id <id> --slug loopzero-sandbox --keep
 *                  [--ttl T] [--idle-timeout I]
 *   crabbox inspect --id <id> --json             `{ id, state, ready }`
 *   crabbox exec --id <id> -- /bin/sh -c <script> [args]
 *   crabbox stop --current-repo --id <id>        releases the lease
 *
 * The lease id is fixed (`cbx_` and 12 hex digits) and chosen by the caller, so a restart or a
 * failed provisioning replays the same id instead of paying for a second machine. Every call runs
 * from `repoDir`, the directory whose repository claim owns the lease: Crabbox refuses `exec` and
 * `stop` from any other.
 *
 * What it isolates is this machine: the shell runs on the leased box, under the kill-on-disconnect
 * wrapper `SshSandbox` uses. Provider credentials stay with the local Crabbox process; the command
 * on the box gets none. Warmup output can carry access tokens, so it is never quoted in an error.
 *
 * Crabbox 0.84.0 advertises both capabilities for direct Daytona leases only
 * (`crabbox exec --check --provider daytona`); every other provider reports them false, and this
 * backend then refuses before anything is allocated.
 *
 * @public
 */

import { spawn, spawnSync } from 'node:child_process'
import { isAbsolute, posix } from 'node:path'

import { ConfigurationError, LoopZeroAgentError } from 'loopzero-sdk/errors'
import {
  SandboxBackend,
  SandboxNotAvailableError,
  SandboxSecurityError,
} from 'loopzero-sdk/sandbox'
import type { ExecuteResult, SandboxConfig, SandboxNetworkPolicy } from 'loopzero-sdk/sandbox'

import {
  ABORTED_EXIT_CODE,
  exitCodeOf,
  REMOTE_EXEC_SCRIPT,
  runRemoteChannel,
} from './ssh-sandbox.js'
import type { SshRunResult, SshSpawn } from './ssh-sandbox.js'
import { seedRemoteWorkspace } from './remote-workspace.js'
import type { RemoteShellChannel, RemoteShellRunOptions } from './remote-workspace.js'

/** A fixed Crabbox lease id: `cbx_` and 12 lowercase hex digits. */
export const CRABBOX_LEASE_ID_PATTERN = /^cbx_[a-f0-9]{12}$/

/** The slug every lease this backend warms up carries, so `crabbox list` names its owner. */
export const CRABBOX_SANDBOX_SLUG = 'loopzero-sandbox'

/** Where commands run on the box unless `remoteWorkDir` says otherwise. */
export const DEFAULT_CRABBOX_REMOTE_DIR = '/workspace/loopzero'

const DURATION_PATTERN = /^\d+(?:ms|s|m|h)$/
const PLAIN_ARGUMENT = /^[^\s-][^\s]*$/
const READY_STATES = new Set(['started', 'running', 'ready'])
const CHECK_TIMEOUT_MS = 10_000
const WARMUP_TIMEOUT_MS = 10 * 60_000
const LIFECYCLE_TIMEOUT_MS = 2 * 60_000
const STOP_TIMEOUT_MS = 5 * 60_000
const CLI_OUTPUT_LIMIT = 64 * 1024

/** Writes stdin to `$2` (absolute), creating its directory; the same script `SshSandbox` uploads with. */
const UPLOAD_SCRIPT = 'mkdir -p -- "$(dirname -- "$2")" && cat > "$2"'

/** A new fixed lease id. Persist it before the first command, so a restart replays the same machine. */
export function mintCrabboxLeaseId(): string {
  return `cbx_${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString('hex')}`
}

/** The lease and how Crabbox provisions it. Every field is checked by `validateCrabboxConfig`. */
export interface CrabboxTarget {
  /** The fixed lease id, `cbx_` and 12 lowercase hex digits ({@link mintCrabboxLeaseId}). */
  readonly leaseId: string
  /** Absolute local directory whose repository claim owns the lease; every `crabbox` call runs there. */
  readonly repoDir: string
  /** The `crabbox` binary. Default `crabbox` on `PATH`. */
  readonly crabboxBin?: string
  /** Crabbox provider, passed as `--provider` to the capability check and to warmup. Default: Crabbox's configured selection. */
  readonly provider?: string
  /** Machine class, passed to warmup as `--class`. */
  readonly machineClass?: string
  /** Maximum lease lifetime, such as `2h`, passed as `--ttl`. */
  readonly ttl?: string
  /** Idle release, such as `30m`, passed as `--idle-timeout`. */
  readonly idleTimeout?: string
  /** Absolute POSIX directory on the box where commands run; created on first use. Default `/workspace/loopzero`. */
  readonly remoteWorkDir?: string
}

/** Configuration for {@link CrabboxSandbox}. `workDir` and `env` do not apply: the box's are its own. */
export interface CrabboxSandboxConfig
  extends CrabboxTarget, Omit<SandboxConfig, 'workDir' | 'env'> {
  /** Replaces `child_process.spawn` for `crabbox` (tests). */
  readonly spawn?: SshSpawn
  /**
   * Absolute local directory copied into the remote directory on first use, while that directory is
   * still empty ({@link seedRemoteWorkspace}). After that the remote copy is the workspace. Absent:
   * nothing is copied.
   */
  readonly seedFrom?: string
}

/** A `crabbox` call failed or timed out. Carries `subcommand`, `exitCode` and `stderr`. */
export class CrabboxCommandError extends LoopZeroAgentError {
  override readonly name = 'CrabboxCommandError'
  override readonly code = 'sandbox_crabbox_error' as const
  readonly subcommand: string
  readonly exitCode: number | null
  readonly stderr: string
  constructor(subcommand: string, exitCode: number | null, stderr: string, timedOut = false) {
    const how = timedOut ? 'timed out' : `failed with exit code ${String(exitCode)}`
    // not retryable as is: the same call against the same lease and claim fails the same way
    super(`crabbox ${subcommand} ${how}: ${stderr.trim() || 'no stderr'}`, {
      code: 'sandbox_crabbox_error',
      isRetryable: false,
    })
    this.subcommand = subcommand
    this.exitCode = exitCode
    this.stderr = stderr
  }
}

/** The lease was released or expired: the fixed id names a machine that no longer exists. */
export class CrabboxLeaseRetiredError extends LoopZeroAgentError {
  override readonly name = 'CrabboxLeaseRetiredError'
  override readonly code = 'sandbox_crabbox_lease_retired' as const
  readonly leaseId: string
  constructor(leaseId: string) {
    // not retryable with the same id: a released fixed id is never reused
    super(
      `Crabbox lease ${leaseId} was released; remove it and mint a new lease id before provisioning again`,
      { code: 'sandbox_crabbox_lease_retired', isRetryable: false },
    )
    this.leaseId = leaseId
  }
}

function invalid(message: string): ConfigurationError {
  return new ConfigurationError(message, { code: 'invalid_crabbox_sandbox_config' })
}

/**
 * Checks a {@link CrabboxTarget} before anything is spawned. Throws `ConfigurationError` with code
 * `invalid_crabbox_sandbox_config` naming the field.
 */
export function validateCrabboxConfig(target: CrabboxTarget): void {
  if (!CRABBOX_LEASE_ID_PATTERN.test(target.leaseId)) {
    throw invalid(
      `Crabbox leaseId must be cbx_ followed by 12 lowercase hex digits; got ${JSON.stringify(target.leaseId)}`,
    )
  }
  if (!isAbsolute(target.repoDir)) {
    throw invalid(`Crabbox repoDir must be an absolute path; got ${JSON.stringify(target.repoDir)}`)
  }
  for (const [field, value] of [
    ['provider', target.provider],
    ['machineClass', target.machineClass],
  ] as const) {
    if (value !== undefined && !PLAIN_ARGUMENT.test(value)) {
      throw invalid(
        `Crabbox ${field} must be a value without spaces that does not start with "-"; got ${JSON.stringify(value)}`,
      )
    }
  }
  for (const [field, value] of [
    ['ttl', target.ttl],
    ['idleTimeout', target.idleTimeout],
  ] as const) {
    if (value !== undefined && !DURATION_PATTERN.test(value)) {
      throw invalid(
        `Crabbox ${field} must be digits followed by ms, s, m or h; got ${JSON.stringify(value)}`,
      )
    }
  }
  const remote = target.remoteWorkDir ?? DEFAULT_CRABBOX_REMOTE_DIR
  if (!remote.startsWith('/') || /[\r\n\0]/.test(remote)) {
    throw invalid(
      `Crabbox remoteWorkDir must be an absolute POSIX path; got ${JSON.stringify(remote)}`,
    )
  }
}

/** What `crabbox exec --check` reports about the configured route. */
export interface CrabboxCapability {
  readonly provider?: string
  readonly execution: boolean
  readonly currentRepoStop: boolean
}

/** Parses `crabbox exec --check` output. Anything but a JSON object with two booleans is refused. */
export function parseCrabboxCapability(stdout: string): CrabboxCapability {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new CrabboxCommandError('exec --check', 0, `expected JSON, got: ${stdout.slice(0, 200)}`)
  }
  const record = parsed as Partial<Record<string, unknown>> | null
  if (
    record === null ||
    typeof record !== 'object' ||
    typeof record.execution !== 'boolean' ||
    typeof record.currentRepoStop !== 'boolean'
  ) {
    throw new CrabboxCommandError(
      'exec --check',
      0,
      `expected execution and currentRepoStop booleans, got: ${stdout.slice(0, 200)}`,
    )
  }
  return {
    ...(typeof record.provider === 'string' ? { provider: record.provider } : {}),
    execution: record.execution,
    currentRepoStop: record.currentRepoStop,
  }
}

/** What `crabbox inspect --id <id> --json` reports about the lease. */
export interface CrabboxLeaseState {
  readonly state: string
  readonly ready: boolean
}

/** Parses `crabbox inspect --json` for `leaseId`; output naming another lease is refused. */
export function parseCrabboxInspection(stdout: string, leaseId: string): CrabboxLeaseState {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new CrabboxCommandError(
      'inspect',
      0,
      `expected JSON for ${leaseId}, got: ${stdout.slice(0, 200)}`,
    )
  }
  const record = parsed as Partial<Record<string, unknown>> | null
  if (record === null || typeof record !== 'object' || record.id !== leaseId) {
    throw new CrabboxCommandError(
      'inspect',
      0,
      `the output does not describe the requested lease ${leaseId}`,
    )
  }
  const state = typeof record.state === 'string' ? record.state : ''
  return { state, ready: record.ready === true || READY_STATES.has(state) }
}

/** The `warmup` arguments for the target. */
export function crabboxWarmupArgs(target: CrabboxTarget): string[] {
  return [
    'warmup',
    ...(target.provider === undefined ? [] : ['--provider', target.provider]),
    ...(target.machineClass === undefined ? [] : ['--class', target.machineClass]),
    '--lease-id',
    target.leaseId,
    '--slug',
    CRABBOX_SANDBOX_SLUG,
    '--keep',
    ...(target.ttl === undefined ? [] : ['--ttl', target.ttl]),
    ...(target.idleTimeout === undefined ? [] : ['--idle-timeout', target.idleTimeout]),
  ]
}

/** The `exec` arguments that run `script` with positional `args` under `/bin/sh` on the lease. */
export function crabboxExecArgs(
  leaseId: string,
  script: string,
  args: readonly string[] = [],
): string[] {
  return ['exec', '--id', leaseId, '--', '/bin/sh', '-c', script, 'loopzero-crabbox', ...args]
}

/** Result of the offline capability check. Never throws. */
export type CrabboxProbe =
  | { readonly ok: true; readonly capability: CrabboxCapability }
  | { readonly ok: false; readonly reason: string }

/** What {@link probeCrabbox} runs; a test passes its own. */
export type CrabboxProbeSpawn = (
  bin: string,
  args: readonly string[],
  cwd: string,
) => {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

function realProbe(
  bin: string,
  args: readonly string[],
  cwd: string,
): ReturnType<CrabboxProbeSpawn> {
  const result = spawnSync(bin, [...args], {
    encoding: 'utf8',
    timeout: CHECK_TIMEOUT_MS,
    cwd,
    env: { ...process.env },
  })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Runs `crabbox exec --check` synchronously from `repoDir`: the CLI must run and the configured
 * provider must advertise both claim-owned execution and repository-scoped cleanup. Contacts no
 * provider and proves no credential; the first warmup does.
 */
export function probeCrabbox(
  target: CrabboxTarget,
  probe: CrabboxProbeSpawn = realProbe,
): CrabboxProbe {
  try {
    validateCrabboxConfig(target)
  } catch (error) {
    return { ok: false, reason: (error as Error).message }
  }
  const bin = target.crabboxBin ?? 'crabbox'
  const result = probe(
    bin,
    ['exec', '--check', ...(target.provider === undefined ? [] : ['--provider', target.provider])],
    target.repoDir,
  )
  if (result.error !== undefined) {
    const code = (result.error as NodeJS.ErrnoException).code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? `${bin} was not found on PATH`
          : `${bin} exec --check failed: ${result.error.message}`,
    }
  }
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `${bin} exec --check exited with ${String(result.status)}: ${result.stderr.trim() || 'no stderr'}`,
    }
  }
  let capability: CrabboxCapability
  try {
    capability = parseCrabboxCapability(result.stdout)
  } catch (error) {
    return { ok: false, reason: (error as Error).message }
  }
  if (!capability.execution || !capability.currentRepoStop) {
    return {
      ok: false,
      reason: `Crabbox provider ${capability.provider ?? target.provider ?? '(configured)'} lacks claim-owned exec or repository-scoped cleanup (execution=${String(capability.execution)}, currentRepoStop=${String(capability.currentRepoStop)}); upgrade Crabbox or choose a provider that advertises both`,
    }
  }
  return { ok: true, capability }
}

/**
 * Sandbox backend that runs each command on a Crabbox-leased machine. It is also the
 * {@link RemoteShellChannel} an `SshFilesystem` takes, so the file tools act on the same directory.
 */
export class CrabboxSandbox extends SandboxBackend implements RemoteShellChannel {
  /** The box's own egress: this backend restricts nothing there. */
  override readonly networkPolicy: SandboxNetworkPolicy = { mode: 'unrestricted' }
  private readonly target: CrabboxTarget &
    Required<Pick<CrabboxTarget, 'crabboxBin' | 'remoteWorkDir'>>
  private readonly spawnClient: SshSpawn
  private ready: Promise<void> | undefined
  /** The absolute directory on the box where commands run. */
  readonly remoteWorkDir: string
  private readonly seedFrom: string | undefined

  constructor(config: CrabboxSandboxConfig) {
    validateCrabboxConfig(config)
    const remoteWorkDir = posix.normalize(config.remoteWorkDir ?? DEFAULT_CRABBOX_REMOTE_DIR)
    super({
      workDir: remoteWorkDir,
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.maxOutputBytes === undefined ? {} : { maxOutputBytes: config.maxOutputBytes }),
    })
    const { spawn: spawnClient, ...target } = config
    this.target = { ...target, crabboxBin: config.crabboxBin ?? 'crabbox', remoteWorkDir }
    this.spawnClient = spawnClient ?? spawn
    this.remoteWorkDir = remoteWorkDir
    this.seedFrom = config.seedFrom
  }

  /** Runs `script` on the box under `sh -c`, `args` as `$1`, `$2`, ...; provisions the lease first when needed. */
  async runShellScript(
    script: string,
    args: readonly string[],
    opts: RemoteShellRunOptions,
  ): Promise<SshRunResult> {
    await this.ensureReady()
    return this.scriptOnBox(script, args, opts)
  }

  /** `crabbox:<provider>/<class>:<lease>:<dir>`. Carries no secret. */
  describe(): string {
    return `crabbox:${this.target.provider ?? 'configured'}/${this.target.machineClass ?? 'default'}:${this.target.leaseId}:${this.target.remoteWorkDir}`
  }

  /**
   * Checks the capability, warms the fixed lease up (idempotent for the same id), waits for it to
   * report ready and creates the remote directory. Runs once per instance; a failure is not cached.
   * A lease Crabbox reports released raises {@link CrabboxLeaseRetiredError}.
   */
  ensureReady(): Promise<void> {
    if (this.ready === undefined) {
      const attempt = this.provision()
      this.ready = attempt
      attempt.catch(() => {
        if (this.ready === attempt) this.ready = undefined
      })
    }
    return this.ready
  }

  async execute(command: string, opts?: { timeoutMs?: number }): Promise<ExecuteResult> {
    await this.ensureReady()
    return this.toResult(await this.exec(command, { timeoutMs: this.timeoutOf(opts) }))
  }

  override async executeStreaming(
    command: string,
    opts?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    if (opts?.signal?.aborted === true)
      return { stdout: '', stderr: '', exitCode: ABORTED_EXIT_CODE, timedOut: false }
    await this.ensureReady()
    return this.toResult(
      await this.exec(command, {
        timeoutMs: this.timeoutOf(opts),
        ...(opts?.onStdoutLine === undefined ? {} : { onStdoutLine: opts.onStdoutLine }),
        ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
      }),
    )
  }

  /** Writes `content` to `path` on the box; a relative path resolves against the remote directory, and a path outside it is refused. */
  async uploadFile(path: string, content: string | Buffer): Promise<void> {
    const root = this.target.remoteWorkDir
    const target = path.startsWith('/') ? posix.normalize(path) : posix.normalize(`${root}/${path}`)
    if (target !== root && !target.startsWith(`${root === '/' ? '' : root}/`)) {
      throw new SandboxSecurityError(
        `uploadFile path escapes the Crabbox working directory ${root}: ${path}`,
      )
    }
    await this.ensureReady()
    const r = await this.crabbox(
      crabboxExecArgs(this.target.leaseId, UPLOAD_SCRIPT, [root, target]),
      {
        timeoutMs: this.timeoutOf(undefined),
        input: content,
      },
    )
    if (r.timedOut) throw new Error(`uploadFile to ${this.describe()} timed out: ${target}`)
    if (r.code !== 0) throw new CrabboxCommandError('exec (upload)', r.code, r.stderr)
  }

  /** Releases the lease (`crabbox stop --current-repo --id <id>`). The id must not be used again. */
  async remove(): Promise<void> {
    this.ready = undefined
    const r = await this.crabbox(['stop', '--current-repo', '--id', this.target.leaseId], {
      timeoutMs: STOP_TIMEOUT_MS,
    })
    if (r.code !== 0) throw new CrabboxCommandError('stop', r.code, r.stderr, r.timedOut)
  }

  private async provision(): Promise<void> {
    const check = await this.crabbox(
      [
        'exec',
        '--check',
        ...(this.target.provider === undefined ? [] : ['--provider', this.target.provider]),
      ],
      { timeoutMs: CHECK_TIMEOUT_MS },
    )
    if (check.code !== 0)
      throw new CrabboxCommandError('exec --check', check.code, check.stderr, check.timedOut)
    const capability = parseCrabboxCapability(check.stdout)
    if (!capability.execution || !capability.currentRepoStop) {
      throw new SandboxNotAvailableError(
        `Crabbox provider ${capability.provider ?? this.target.provider ?? '(configured)'} lacks claim-owned exec or repository-scoped cleanup; upgrade Crabbox or choose a provider that advertises both`,
      )
    }
    const warm = await this.crabbox(crabboxWarmupArgs(this.target), {
      timeoutMs: WARMUP_TIMEOUT_MS,
    })
    if (warm.code !== 0) {
      const lease = await this.inspect().catch(() => undefined)
      if (lease?.state === 'released') throw new CrabboxLeaseRetiredError(this.target.leaseId)
      // Warmup can print token-bearing SSH commands even when a later step fails: only the status is kept.
      throw new CrabboxCommandError(
        'warmup',
        warm.code,
        warm.timedOut ? '' : 'output withheld: warmup can print access tokens',
        warm.timedOut,
      )
    }
    const lease = await this.inspect()
    if (lease.state === 'released') throw new CrabboxLeaseRetiredError(this.target.leaseId)
    if (!lease.ready) {
      throw new SandboxNotAvailableError(
        `Crabbox lease ${this.target.leaseId} is not ready (state ${lease.state || 'unknown'})`,
      )
    }
    const made = await this.crabbox(
      crabboxExecArgs(this.target.leaseId, 'mkdir -p -- "$1"', [this.target.remoteWorkDir]),
      {
        timeoutMs: LIFECYCLE_TIMEOUT_MS,
      },
    )
    if (made.code !== 0)
      throw new CrabboxCommandError('exec (mkdir)', made.code, made.stderr, made.timedOut)
    if (this.seedFrom !== undefined) {
      await seedRemoteWorkspace(
        {
          remoteWorkDir: this.remoteWorkDir,
          describe: () => this.describe(),
          runShellScript: (script, args, opts) => this.scriptOnBox(script, args, opts),
        },
        this.seedFrom,
      )
    }
  }

  private scriptOnBox(
    script: string,
    args: readonly string[],
    opts: RemoteShellRunOptions,
  ): Promise<SshRunResult> {
    return this.crabbox(
      crabboxExecArgs(this.target.leaseId, script, args),
      { timeoutMs: opts.timeoutMs, input: opts.input ?? '' },
      { maxOutputBytes: opts.maxOutputBytes },
    )
  }

  private async inspect(): Promise<CrabboxLeaseState> {
    const r = await this.crabbox(['inspect', '--id', this.target.leaseId, '--json'], {
      timeoutMs: LIFECYCLE_TIMEOUT_MS,
    })
    if (r.code !== 0) throw new CrabboxCommandError('inspect', r.code, r.stderr, r.timedOut)
    return parseCrabboxInspection(r.stdout, this.target.leaseId)
  }

  private exec(
    command: string,
    opts: { timeoutMs: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<SshRunResult> {
    // stdin stays open: closing it is what tells the remote wrapper to kill the command's group.
    return this.crabbox(
      crabboxExecArgs(this.target.leaseId, REMOTE_EXEC_SCRIPT, [
        this.target.remoteWorkDir,
        command,
      ]),
      opts,
      {
        keepStdinOpen: true,
        maxOutputBytes: this.config.maxOutputBytes ?? 5 * 1024 * 1024,
      },
    )
  }

  private crabbox(
    args: readonly string[],
    opts: {
      timeoutMs: number
      input?: string | Buffer
      onStdoutLine?: (line: string) => void
      signal?: AbortSignal
    },
    stream: { readonly keepStdinOpen?: boolean; readonly maxOutputBytes?: number } = {},
  ): Promise<SshRunResult> {
    return runRemoteChannel(
      // Provider credentials belong to the local Crabbox process, which reads them from its environment.
      { bin: this.target.crabboxBin, args, env: { ...process.env } },
      {
        ...opts,
        maxOutputBytes: stream.maxOutputBytes ?? CLI_OUTPUT_LIMIT,
        ...(opts.input === undefined && stream.keepStdinOpen !== true ? { input: '' } : {}),
      },
      (bin, argv, options) => this.spawnClient(bin, argv, { ...options, cwd: this.target.repoDir }),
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
