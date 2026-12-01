/**
 * `PodmanSandbox`: the SDK's `DockerSandbox` run through a rootless Podman.
 *
 * Podman's CLI takes the same `run` options Docker's does, so the container is built by the very
 * argv `DockerSandbox` builds: read-only root filesystem, a `/tmp` tmpfs, every capability dropped,
 * `no-new-privileges`, a 512-process limit, no network unless `network: true`, the host user's
 * `uid:gid`, and the workspace as the only writable bind mount (`:ro` under `readOnlyWorkspace`).
 * Reusing that builder is what keeps the two backends' guarantees identical.
 *
 * One option is added, and only to `run`: `--userns=keep-id`. A rootless Podman maps the host user to
 * root inside the container, so `--user <uid>:<gid>` alone would run the command as a subordinate id
 * that cannot write the bind-mounted workspace. `keep-id` maps the host user to the same id inside.
 *
 * Two things differ from Docker. The default image is fully qualified
 * (`docker.io/library/alpine:3`), because Podman refuses an ambiguous short name when it cannot ask.
 * And there is no `openTerminal`: `DockerSandbox` attaches a terminal through the Docker Engine API,
 * which a Podman installation does not serve by default.
 *
 * @public
 */

import { spawnSync } from 'node:child_process'

import { ConfigurationError, LoopZeroAgentError } from 'loopzero-sdk/errors'
import { defaultDockerRunner, DockerSandbox, SandboxNotAvailableError } from 'loopzero-sdk/sandbox'
import type { DockerRunner, DockerSandboxConfig, SandboxContainer } from 'loopzero-sdk/sandbox'

/** The image `PodmanSandbox` runs when none is given. */
export const DEFAULT_PODMAN_IMAGE = 'docker.io/library/alpine:3'

/** Configuration for {@link PodmanSandbox}: `DockerSandboxConfig` with `podmanBin` in place of `dockerBin`. */
export interface PodmanSandboxConfig extends Omit<DockerSandboxConfig, 'dockerBin'> {
  /** Podman binary. Default `podman`. */
  readonly podmanBin?: string
}

/**
 * `runner` with `--userns=keep-id` added to every `run`, and every other subcommand passed through
 * unchanged. Exported so a caller that wraps the runner (a recorder in a test, a logger) keeps the
 * user namespace mapping.
 */
export function withKeepIdUserNamespace(runner: DockerRunner): DockerRunner {
  return (args, opts) =>
    runner(args[0] === 'run' ? ['run', '--userns=keep-id', ...args.slice(1)] : args, opts)
}

/** Sandbox backend that runs each command in a throwaway rootless Podman container. */
export class PodmanSandbox extends DockerSandbox {
  constructor(config: PodmanSandboxConfig = {}) {
    const { podmanBin, runner, ...rest } = config
    super({
      ...rest,
      image: config.image ?? DEFAULT_PODMAN_IMAGE,
      runner: withKeepIdUserNamespace(runner ?? defaultDockerRunner(podmanBin ?? 'podman')),
    })
    this.openTerminal = undefined
  }
}

/** Result of probing for Podman. Detection never throws. */
export type PodmanDetection =
  | {
      readonly ok: true
      readonly bin: string
      readonly version: string
      readonly rootless: boolean
    }
  | { readonly ok: false; readonly reason: string }

/** What {@link detectPodman} runs; a test passes its own. */
export type PodmanProbeSpawn = (
  bin: string,
  args: readonly string[],
) => {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: Error
}

function realProbe(bin: string, args: readonly string[]): ReturnType<PodmanProbeSpawn> {
  const result = spawnSync(bin, [...args], { encoding: 'utf8', timeout: 30_000 })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.error === undefined ? {} : { error: result.error }),
  }
}

/**
 * Whether Podman can run here: `podman --version` answers, and `podman info` reports whether it runs
 * rootless. Synchronous, so a caller can refuse to start before it builds anything.
 */
export function detectPodman(
  podmanBin = 'podman',
  probe: PodmanProbeSpawn = realProbe,
): PodmanDetection {
  const version = probe(podmanBin, ['--version'])
  if (version.error !== undefined) {
    const code = (version.error as NodeJS.ErrnoException).code
    return {
      ok: false,
      reason:
        code === 'ENOENT'
          ? `${podmanBin} was not found on PATH`
          : `${podmanBin} --version failed: ${version.error.message}`,
    }
  }
  if (version.status !== 0)
    return {
      ok: false,
      reason: `${podmanBin} --version exited with ${String(version.status)}: ${version.stderr.trim()}`,
    }
  const info = probe(podmanBin, ['info', '--format', '{{.Host.Security.Rootless}}'])
  if (info.error !== undefined || info.status !== 0) {
    const detail = info.error?.message ?? (info.stderr.trim() || 'exit ' + String(info.status))
    return { ok: false, reason: `${podmanBin} info failed: ${detail}` }
  }
  return {
    ok: true,
    bin: podmanBin,
    version: version.stdout.trim(),
    rootless: info.stdout.trim() === 'true',
  }
}

/**
 * Throws `SandboxNotAvailableError` unless Podman is installed and runs rootless; returns the
 * detection otherwise. A rootful Podman is refused because it is not the isolation this backend
 * promises: its containers' root is the host's root.
 */
export function assertRootlessPodman(
  podmanBin = 'podman',
  probe: PodmanProbeSpawn = realProbe,
): PodmanDetection & { readonly ok: true } {
  const detection = detectPodman(podmanBin, probe)
  if (!detection.ok)
    throw new SandboxNotAvailableError(
      `Podman sandbox unavailable: ${detection.reason}; install Podman or choose another sandbox backend`,
    )
  if (!detection.rootless)
    throw new SandboxNotAvailableError(
      `Podman sandbox unavailable: ${podmanBin} runs rootful; run it as an unprivileged user (rootless)`,
    )
  return detection
}

interface PodmanPsEntry {
  readonly Id?: string
  readonly Names?: readonly string[] | string
  readonly State?: string
  readonly Image?: string
  readonly Labels?: Readonly<Record<string, string>> | null
}

/**
 * Lists containers (running or not) that carry every one of `labels`, read from
 * `podman ps --format json`. The SDK's `listSandboxContainers` cannot be pointed at Podman: it parses
 * Docker's `k=v,k2=v2` rendering of labels, and Podman renders them as a Go map.
 */
export async function listPodmanSandboxContainers(
  labels: Readonly<Record<string, string>>,
  options: { readonly runner?: DockerRunner; readonly podmanBin?: string } = {},
): Promise<SandboxContainer[]> {
  if (Object.keys(labels).length === 0) {
    // An empty filter would select every container on the host.
    throw new ConfigurationError('At least one label is required to select sandbox containers', {
      code: 'invalid_docker_label',
    })
  }
  const runner = options.runner ?? defaultDockerRunner(options.podmanBin ?? 'podman')
  const filters = Object.entries(labels).flatMap(([k, v]) => ['--filter', `label=${k}=${v}`])
  const r = await runner(['ps', '-a', ...filters, '--format', 'json'], {
    timeoutMs: 30_000,
    maxOutputBytes: 5 * 1024 * 1024,
  })
  if (r.timedOut || r.code !== 0) {
    throw new PodmanCommandError('ps', r.code, r.stderr, r.timedOut)
  }
  const text = r.stdout.trim()
  const parsed: unknown = text === '' ? [] : JSON.parse(text)
  if (!Array.isArray(parsed))
    throw new PodmanCommandError(
      'ps',
      r.code,
      `expected a JSON array from podman ps, got: ${text.slice(0, 200)}`,
    )
  return (parsed as PodmanPsEntry[]).map((entry) => ({
    id: entry.Id ?? '',
    name: typeof entry.Names === 'string' ? entry.Names : (entry.Names?.[0] ?? ''),
    state: entry.State ?? '',
    image: entry.Image ?? '',
    labels: { ...(entry.Labels ?? {}) },
  }))
}

/**
 * Removes the containers carrying every one of `labels`. A running one is left alone unless
 * `includeRunning` is true; the ones left are returned in `skippedRunning`.
 */
export async function removePodmanSandboxContainers(
  labels: Readonly<Record<string, string>>,
  options: {
    readonly runner?: DockerRunner
    readonly podmanBin?: string
    readonly includeRunning?: boolean
  } = {},
): Promise<{ removed: SandboxContainer[]; skippedRunning: SandboxContainer[] }> {
  const runner = options.runner ?? defaultDockerRunner(options.podmanBin ?? 'podman')
  const all = await listPodmanSandboxContainers(labels, { runner })
  const running = all.filter((c) => c.state === 'running')
  const removed = options.includeRunning === true ? all : all.filter((c) => c.state !== 'running')
  if (removed.length > 0) {
    const r = await runner(['rm', '-f', ...removed.map((c) => c.id)], {
      timeoutMs: 30_000,
      maxOutputBytes: 1024 * 1024,
    })
    if (r.timedOut || r.code !== 0) throw new PodmanCommandError('rm', r.code, r.stderr, r.timedOut)
  }
  return { removed, skippedRunning: options.includeRunning === true ? [] : running }
}

/** A `podman` subcommand failed or timed out. Carries `subcommand`, `exitCode` and `stderr`. */
export class PodmanCommandError extends LoopZeroAgentError {
  override readonly name = 'PodmanCommandError'
  override readonly code = 'sandbox_podman_error' as const
  readonly subcommand: string
  readonly exitCode: number | null
  readonly stderr: string
  constructor(subcommand: string, exitCode: number | null, stderr: string, timedOut = false) {
    const how = timedOut ? 'timed out' : `failed with exit code ${String(exitCode)}`
    // not retryable: the same podman call against the same state fails the same way
    super(`podman ${subcommand} ${how}: ${stderr.trim() || 'no stderr'}`, {
      code: 'sandbox_podman_error',
      isRetryable: false,
    })
    this.subcommand = subcommand
    this.exitCode = exitCode
    this.stderr = stderr
  }
}
