/**
 * `MxcSandbox`: a `SandboxBackend` that runs each command in a Windows ProcessContainer through
 * Microsoft eXecution Container (MXC, https://github.com/microsoft/mxc, MIT).
 *
 * MXC's Windows executor, `wxc-exec.exe` (shipped in `@microsoft/mxc-sdk` under `bin/x64` and
 * `bin/arm64`), takes one JSON container-creation request, base64-encoded on its command line, and
 * runs the request's command in an AppContainer-based ProcessContainer that sees only the paths the
 * request grants. This backend builds that request the way OpenClaw's MXC plugin does (schema
 * `0.7.0-alpha`, the version `@microsoft/mxc-sdk@0.9.0` speaks) and starts the executor directly:
 *
 *   wxc-exec.exe --probe                          JSON; a selected isolation `tier` means the host can run it
 *   wxc-exec.exe --config-base64 <request>        runs one command, forwarding its streams and exit status
 *
 * Every command is its own container, destroyed on exit: there is no long-lived container per
 * session. The workspace is granted read-write (read-only under `readOnlyWorkspace`), a fresh
 * per-command temp directory is granted read-write, and Program Files, System32 and SysWOW64 are
 * granted read-only. With `network: 'none'` (the default) the container gets no `internetClient`
 * capability and the request blocks outbound traffic.
 *
 * The request, including the command and its environment, travels on the executor's argv, where a
 * host user allowed to inspect processes can read it (microsoft/mxc#626). Put no secret in a command
 * or in `processEnv`.
 *
 * Only Windows hosts run it: on any other platform `execute` raises `SandboxNotAvailableError`.
 *
 * @public
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import {
  SandboxBackend,
  SandboxNotAvailableError,
  SandboxSecurityError,
} from 'loopzero-sdk/sandbox'
import type { ExecuteResult, SandboxConfig, SandboxNetworkPolicy } from 'loopzero-sdk/sandbox'

import { isWithin, resolveRealPath } from '../tools/real-path.js'

import { ABORTED_EXIT_CODE, exitCodeOf, runRemoteChannel } from './ssh-sandbox.js'
import type { SshRunResult, SshSpawn } from './ssh-sandbox.js'

/** The request schema version this backend writes: the one `@microsoft/mxc-sdk@0.9.0` and OpenClaw use. */
export const MXC_SCHEMA_VERSION = '0.7.0-alpha'

/** Isolation tiers `wxc-exec --probe` can select; any of them means the host can run a ProcessContainer. */
export const MXC_ISOLATION_TIERS = [
  'base-container',
  'appcontainer-bfs',
  'appcontainer-dacl',
] as const

/** Variables the executor process itself is started with. */
const LAUNCHER_ENV_KEYS = [
  'SystemRoot',
  'SystemDrive',
  'ComSpec',
  'WINDIR',
  'PATH',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
] as const

/**
 * The OS variables the contained `cmd.exe` needs. A non-empty `process.env` replaces the container's
 * whole environment block, so these are copied from the host and nothing else is.
 */
const CONTAINER_ENV_KEYS = [
  ...LAUNCHER_ENV_KEYS,
  'ProgramData',
  'ALLUSERSPROFILE',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'PUBLIC',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION',
  'NUMBER_OF_PROCESSORS',
] as const

/** One container-creation request, as the `0.7.0-alpha` schema describes the fields this backend sets. */
export interface MxcContainerRequest {
  readonly version: string
  readonly containerId: string
  readonly containment: 'process' | 'processcontainer'
  readonly lifecycle: { readonly destroyOnExit: true; readonly preservePolicy: false }
  readonly process: {
    readonly commandLine: string
    readonly cwd: string
    readonly env: readonly string[]
    readonly timeout: number
  }
  readonly filesystem: {
    readonly readonlyPaths: readonly string[]
    readonly readwritePaths: readonly string[]
  }
  readonly ui: { readonly disable: true; readonly clipboard: 'none'; readonly injection: false }
  readonly network: {
    readonly defaultPolicy: 'allow' | 'block'
    readonly enforcementMode: 'capabilities'
  }
  readonly processContainer: {
    readonly leastPrivilege: true
    readonly capabilities: readonly string[]
    readonly ui: {
      readonly isolation: 'container'
      readonly desktopSystemControl: false
      readonly systemSettings: 'none'
      readonly ime: false
    }
  }
}

/** What {@link buildMxcContainerRequest} builds a request from. */
export interface MxcRequestInput {
  readonly containerId: string
  readonly commandLine: string
  readonly cwd: string
  readonly env: readonly string[]
  readonly timeoutMs: number
  readonly readonlyPaths: readonly string[]
  readonly readwritePaths: readonly string[]
  readonly network: 'none' | 'default'
  readonly containment?: 'process' | 'processcontainer'
}

/**
 * The request for one command. A path granted read-write is dropped from the read-only list, so the
 * two never overlap: ProcessContainer lets a writable parent override a nested read-only grant.
 */
export function buildMxcContainerRequest(input: MxcRequestInput): MxcContainerRequest {
  const networkAllowed = input.network === 'default'
  const readwrite = unique(input.readwritePaths)
  const readwriteKeys = new Set(readwrite.map(comparablePath))
  return {
    version: MXC_SCHEMA_VERSION,
    containerId: input.containerId,
    containment: input.containment ?? 'process',
    lifecycle: { destroyOnExit: true, preservePolicy: false },
    process: {
      commandLine: input.commandLine,
      cwd: input.cwd,
      env: input.env,
      timeout: Math.max(1, Math.trunc(input.timeoutMs)),
    },
    filesystem: {
      readonlyPaths: unique(input.readonlyPaths).filter(
        (path) => !readwriteKeys.has(comparablePath(path)),
      ),
      readwritePaths: readwrite,
    },
    ui: { disable: true, clipboard: 'none', injection: false },
    network: { defaultPolicy: networkAllowed ? 'allow' : 'block', enforcementMode: 'capabilities' },
    processContainer: {
      leastPrivilege: true,
      capabilities: networkAllowed ? ['internetClient'] : [],
      ui: {
        isolation: 'container',
        desktopSystemControl: false,
        systemSettings: 'none',
        ime: false,
      },
    },
  }
}

/** The executor's argv (without the binary) for a request. */
export function mxcExecutorArgs(request: MxcContainerRequest): string[] {
  return ['--config-base64', Buffer.from(JSON.stringify(request), 'utf8').toString('base64')]
}

/**
 * `cmd.exe /d /s /c "<script>"`: `/d` skips AutoRun, `/s` strips exactly the outer quote pair, so a
 * script keeps its own quotes. The shell is `ComSpec` from `hostEnv`, else `cmd.exe`.
 */
export function buildMxcCommandLine(
  script: string,
  hostEnv: NodeJS.ProcessEnv = process.env,
): string {
  const comspec = hostEnv.ComSpec?.trim()
  const shell = comspec === undefined || comspec === '' ? 'cmd.exe' : comspec
  return `${shell} /d /s /c "${script}"`
}

/**
 * The container's environment block, `NAME=value` sorted by name: the OS variables cmd.exe needs,
 * from `hostEnv`, then `callerEnv` over them (case-insensitively, as Windows compares names). A name
 * containing `=` is dropped, so a caller cannot smuggle a second entry into the block.
 */
export function buildMxcEnvironment(
  callerEnv: Readonly<Record<string, string>>,
  hostEnv: NodeJS.ProcessEnv = process.env,
): string[] {
  const entries = new Map<string, { key: string; value: string }>()
  const put = (key: string, value: string | undefined): void => {
    if (key === '' || key.includes('=') || value === undefined) return
    entries.set(key.toLowerCase(), { key, value })
  }
  for (const key of CONTAINER_ENV_KEYS) put(key, envValue(hostEnv, key))
  for (const [key, value] of Object.entries(callerEnv)) put(key, value)
  return [...entries.values()]
    .sort((a, b) => compareOrdinal(a.key, b.key))
    .map(({ key, value }) => `${key}=${value}`)
}

/** Orders by UTF-16 code unit, the same on every locale. */
function compareOrdinal(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** Program Files (both), System32 and SysWOW64, as `hostEnv` names them; the read-only baseline. */
export function mxcBaselineReadonlyPaths(hostEnv: NodeJS.ProcessEnv = process.env): string[] {
  const systemRoot =
    firstSet(envValue(hostEnv, 'SystemRoot'), envValue(hostEnv, 'WINDIR')) ?? 'C:\\Windows'
  return unique([
    firstSet(envValue(hostEnv, 'ProgramFiles'), envValue(hostEnv, 'ProgramW6432')) ??
      'C:\\Program Files',
    firstSet(envValue(hostEnv, 'ProgramFiles(x86)')) ?? 'C:\\Program Files (x86)',
    win32.join(systemRoot, 'System32'),
    win32.join(systemRoot, 'SysWOW64'),
  ])
}

/** Result of `wxc-exec --probe`. Never throws. */
export type MxcProbe =
  | { readonly ok: true; readonly tier: string; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly reason: string }

/** What {@link probeMxcExecutor} runs; a test passes its own. */
export type MxcProbeSpawn = (
  bin: string,
  args: readonly string[],
) => {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

function realProbe(bin: string, args: readonly string[]): ReturnType<MxcProbeSpawn> {
  const result = spawnSync(bin, [...args], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Whether this host can run MXC ProcessContainers: it must be Windows, and the executor's own host
 * check (`wxc-exec --probe`) must select an isolation tier. The check can exit 0 and still select
 * none; only a tier counts.
 */
export function probeMxcExecutor(
  executorPath: string,
  options: { readonly platform?: NodeJS.Platform; readonly probe?: MxcProbeSpawn } = {},
): MxcProbe {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32')
    return {
      ok: false,
      reason: `MXC ProcessContainer runs only on Windows hosts; this host is ${platform}`,
    }
  if (!isAbsolutePath(executorPath))
    return {
      ok: false,
      reason: `the MXC executor path must be absolute; got ${JSON.stringify(executorPath)}`,
    }
  const result = (options.probe ?? realProbe)(executorPath, ['--probe'])
  if (result.error !== undefined)
    return { ok: false, reason: `${executorPath} --probe could not run: ${result.error.message}` }
  if (result.status !== 0) {
    return {
      ok: false,
      reason: `${executorPath} --probe exited with ${String(result.status)}: ${result.stderr.trim() || 'no stderr'}`,
    }
  }
  return parseMxcProbeOutput(executorPath, result.stdout)
}

/** The verdict in the JSON `wxc-exec --probe` prints: a known tier, or the reason there is none. */
function parseMxcProbeOutput(executorPath: string, stdout: string): MxcProbe {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return { ok: false, reason: `${executorPath} --probe did not print JSON` }
  }
  const record = parsed as { tier?: unknown; warnings?: unknown; error?: unknown } | null
  const tier = record?.tier
  if (typeof tier !== 'string' || !(MXC_ISOLATION_TIERS as readonly string[]).includes(tier)) {
    const why =
      typeof record?.error === 'string' ? record.error : 'the check selected no isolation tier'
    return { ok: false, reason: `MXC cannot select an isolation tier on this host: ${why}` }
  }
  const warnings = Array.isArray(record?.warnings)
    ? record.warnings.filter((w): w is string => typeof w === 'string')
    : []
  return { ok: true, tier, warnings }
}

/** Configuration for {@link MxcSandbox}. */
export interface MxcSandboxConfig extends Omit<SandboxConfig, 'workDir' | 'env'> {
  /** Absolute path of `wxc-exec.exe`, such as `node_modules\@microsoft\mxc-sdk\bin\x64\wxc-exec.exe`. */
  readonly executorPath: string
  /** Absolute host directory the commands run in: the only workspace the container sees. */
  readonly workDir: string
  /** Grant the workspace read-only instead of read-write. Default false. */
  readonly readOnlyWorkspace?: boolean
  /** `none` (default) blocks outbound traffic; `default` grants the `internetClient` capability. */
  readonly network?: 'none' | 'default'
  /** MXC containment; both values resolve to a Windows ProcessContainer. Default `process`. */
  readonly containment?: 'process' | 'processcontainer'
  /** Extra absolute host paths granted read-only. Each must exist when a command runs. */
  readonly additionalReadonlyPaths?: readonly string[]
  /** Extra absolute host paths granted read-write. Each must exist when a command runs. */
  readonly additionalReadwritePaths?: readonly string[]
  /** Variables set inside the container on top of the OS ones. Never a secret: they travel on argv. */
  readonly processEnv?: Readonly<Record<string, string>>
  /** Where each command's private temp directory is made. Default the host's temp directory. */
  readonly tempRoot?: string
  /** The host environment the OS variables and baseline paths are read from. Default `process.env`. */
  readonly hostEnv?: NodeJS.ProcessEnv
  /** Replaces `process.platform` (tests). */
  readonly platform?: NodeJS.Platform
  /** Replaces `child_process.spawn` for the executor (tests). */
  readonly spawn?: SshSpawn
}

function invalid(message: string): ConfigurationError {
  return new ConfigurationError(message, { code: 'invalid_mxc_sandbox_config' })
}

/** Checks an {@link MxcSandboxConfig}. Throws `ConfigurationError` with code `invalid_mxc_sandbox_config` naming the field. */
export function validateMxcConfig(config: MxcSandboxConfig): void {
  if (!isAbsolutePath(config.executorPath))
    throw invalid(
      `MXC executorPath must be an absolute path; got ${JSON.stringify(config.executorPath)}`,
    )
  if (!isAbsolutePath(config.workDir))
    throw invalid(`MXC workDir must be an absolute path; got ${JSON.stringify(config.workDir)}`)
  // Typed callers cannot pass anything else; a JavaScript caller or a parsed setting can.
  const network: unknown = config.network
  const containment: unknown = config.containment
  if (network !== undefined && network !== 'none' && network !== 'default') {
    throw invalid(`MXC network must be none or default; got ${JSON.stringify(network)}`)
  }
  if (
    containment !== undefined &&
    containment !== 'process' &&
    containment !== 'processcontainer'
  ) {
    throw invalid(
      `MXC containment must be process or processcontainer; got ${JSON.stringify(config.containment)}`,
    )
  }
  for (const [field, paths] of [
    ['additionalReadonlyPaths', config.additionalReadonlyPaths],
    ['additionalReadwritePaths', config.additionalReadwritePaths],
  ] as const) {
    for (const path of paths ?? []) {
      if (!isAbsolutePath(path))
        throw invalid(`MXC ${field} entries must be absolute paths; got ${JSON.stringify(path)}`)
    }
  }
}

/** Sandbox backend that runs each command in its own MXC Windows ProcessContainer. */
export class MxcSandbox extends SandboxBackend {
  override readonly networkPolicy: SandboxNetworkPolicy
  private readonly settings: MxcSandboxConfig

  constructor(config: MxcSandboxConfig) {
    validateMxcConfig(config)
    super({
      workDir: config.workDir,
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.maxOutputBytes === undefined ? {} : { maxOutputBytes: config.maxOutputBytes }),
    })
    this.settings = config
    this.networkPolicy = { mode: config.network === 'default' ? 'unrestricted' : 'none' }
  }

  /** `mxc:<workDir>`, with `(read-only)` and `(network)` when they apply. Carries no secret. */
  describe(): string {
    return `mxc:${this.settings.workDir}${this.settings.readOnlyWorkspace === true ? ' (read-only)' : ''}${this.settings.network === 'default' ? ' (network)' : ''}`
  }

  /** The request one command would run with, its temp directory included. Exposed for inspection and tests. */
  buildRequest(command: string, sandboxTempDir: string, timeoutMs: number): MxcContainerRequest {
    const hostEnv = this.settings.hostEnv ?? process.env
    const workspace = this.settings.workDir
    const readwrite = [
      ...(this.settings.readOnlyWorkspace === true ? [] : [workspace]),
      sandboxTempDir,
      ...existing(this.settings.additionalReadwritePaths ?? [], 'additionalReadwritePaths'),
    ]
    const readonly = [
      ...(this.settings.readOnlyWorkspace === true ? [workspace] : []),
      ...mxcBaselineReadonlyPaths(hostEnv).filter((path) => existsSync(path)),
      ...existing(this.settings.additionalReadonlyPaths ?? [], 'additionalReadonlyPaths'),
    ]
    return buildMxcContainerRequest({
      containerId: `loopzero-mxc-${Buffer.from(crypto.getRandomValues(new Uint8Array(6))).toString('hex')}`,
      commandLine: buildMxcCommandLine(command, hostEnv),
      cwd: workspace,
      env: buildMxcEnvironment(
        { ...this.settings.processEnv, TEMP: sandboxTempDir, TMP: sandboxTempDir },
        hostEnv,
      ),
      timeoutMs,
      readonlyPaths: readonly,
      readwritePaths: readwrite,
      network: this.settings.network ?? 'none',
      ...(this.settings.containment === undefined
        ? {}
        : { containment: this.settings.containment }),
    })
  }

  async execute(command: string, opts?: { timeoutMs?: number }): Promise<ExecuteResult> {
    return this.run(command, { timeoutMs: this.timeoutOf(opts) })
  }

  override async executeStreaming(
    command: string,
    opts?: { timeoutMs?: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    if (opts?.signal?.aborted === true)
      return { stdout: '', stderr: '', exitCode: ABORTED_EXIT_CODE, timedOut: false }
    return this.run(command, {
      timeoutMs: this.timeoutOf(opts),
      ...(opts?.onStdoutLine === undefined ? {} : { onStdoutLine: opts.onStdoutLine }),
      ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
    })
  }

  /**
   * Writes `content` to `path` in the workspace, on the host: the container sees the same directory.
   * A relative path resolves against the workspace; a path (or symlinked parent) outside it, or any
   * write under `readOnlyWorkspace`, is refused with `SandboxSecurityError`.
   */
  uploadFile(path: string, content: string | Buffer): Promise<void> {
    return new Promise((resolve) => {
      this.writeUpload(path, content)
      resolve()
    })
  }

  private writeUpload(path: string, content: string | Buffer): void {
    if (this.settings.readOnlyWorkspace === true) {
      throw new SandboxSecurityError(
        `uploadFile refused: the MXC workspace ${this.settings.workDir} is read-only`,
      )
    }
    const root = realpathSync(this.settings.workDir)
    // Every symlink on the way is followed, a dangling one included, before anything is created.
    const destination = resolveRealPath(resolve(root, path))
    if (destination === root || !isWithin(destination, root)) {
      throw new SandboxSecurityError(
        `uploadFile path escapes the MXC workspace ${this.settings.workDir}: ${path}`,
      )
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the real path was confined to the workspace above
    mkdirSync(dirname(destination), { recursive: true })
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the real path was confined to the workspace above
    writeFileSync(destination, content)
  }

  private async run(
    command: string,
    opts: { timeoutMs: number; onStdoutLine?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ExecuteResult> {
    const platform = this.settings.platform ?? process.platform
    if (platform !== 'win32') {
      throw new SandboxNotAvailableError(
        `MXC sandbox unavailable: ProcessContainer runs only on Windows hosts; this host is ${platform}`,
      )
    }
    const tempDir = mkdtempSync(join(this.settings.tempRoot ?? tmpdir(), 'loopzero-mxc-'))
    try {
      const request = this.buildRequest(command, tempDir, opts.timeoutMs)
      const r = await runRemoteChannel(
        {
          bin: this.settings.executorPath,
          args: mxcExecutorArgs(request),
          env: launcherEnv(this.settings.hostEnv ?? process.env),
        },
        { ...opts, maxOutputBytes: this.config.maxOutputBytes ?? 5 * 1024 * 1024, input: '' },
        this.settings.spawn ?? spawn,
      )
      return this.toResult(r)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  private timeoutOf(opts: { timeoutMs?: number } | undefined): number {
    return opts?.timeoutMs ?? this.config.timeoutMs ?? 30_000
  }

  private toResult(r: SshRunResult): ExecuteResult {
    return {
      stdout: this.truncateOutput(r.stdout),
      stderr: this.truncateOutput(r.stderr),
      // A null status (the executor died on a signal) is reported as 1, not as an SSH failure.
      exitCode: r.code === null && !r.timedOut && !r.aborted ? 1 : exitCodeOf(r),
      timedOut: r.timedOut,
    }
  }
}

function existing(paths: readonly string[], field: string): string[] {
  for (const path of paths) {
    if (!existsSync(path)) throw invalid(`MXC ${field} entry ${path} does not exist on this host`)
  }
  return [...paths]
}

function launcherEnv(hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of LAUNCHER_ENV_KEYS) {
    const value = envValue(hostEnv, key)
    if (value !== undefined) env[key] = value
  }
  return env
}

function envValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key]
  const lower = key.toLowerCase()
  return Object.entries(env).find(([name]) => name.toLowerCase() === lower)?.[1]
}

function firstSet(...values: (string | undefined)[]): string | undefined {
  return values.find((value) => value !== undefined && value.trim() !== '')
}

function isAbsolutePath(path: string): boolean {
  return path !== '' && (isAbsolute(path) || win32.isAbsolute(path))
}

/** Windows compares paths case-insensitively and with either separator. */
function comparablePath(path: string): string {
  let end = path.length
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) end -= 1
  return path.slice(0, end).replaceAll('/', '\\').toLowerCase()
}

function unique(paths: readonly string[]): string[] {
  const seen = new Set<string>()
  return paths.filter((path) => {
    const key = comparablePath(path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
