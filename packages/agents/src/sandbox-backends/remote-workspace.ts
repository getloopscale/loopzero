/**
 * The workspace of a sandbox whose shell runs on another machine (OpenShell, Crabbox): a
 * {@link RemoteShellChannel} that runs one `sh` script there, and {@link seedRemoteWorkspace}, which
 * copies a local directory into the remote working directory once, when that directory is still
 * empty. After the seed the remote directory is the only copy the agent works on: the shell runs
 * there, and an `SshFilesystem` built on the same channel points the file tools there too. Nothing is
 * copied back, and a later edit on this machine does not reach the sandbox.
 *
 * `.git` entries are left out at every depth, so the repository's history, credentials and hooks stay
 * on this machine. The seed writes a marker into the remote directory before it extracts and removes
 * it after, so a seed that was cut off is redone in full on the next use instead of being taken for
 * a finished workspace.
 *
 * @public
 */

import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { SshRunResult } from './ssh-sandbox.js'

/** What one call of {@link RemoteShellChannel.runShellScript} takes. */
export interface RemoteShellRunOptions {
  readonly timeoutMs: number
  readonly maxOutputBytes: number
  /** Bytes for the script's stdin, which is then closed. Absent: stdin is closed at once. */
  readonly input?: string | Buffer
}

/** A way to run one POSIX `sh` script on the machine a remote sandbox runs its shell on. */
export interface RemoteShellChannel {
  /** Absolute POSIX directory the sandbox's commands run in. */
  readonly remoteWorkDir: string
  /** A description carrying no secret, for error messages. */
  describe(): string
  /** Runs `script` under `sh -c` with `args` as `$1`, `$2`, ... and returns its status and output. */
  runShellScript(
    script: string,
    args: readonly string[],
    opts: RemoteShellRunOptions,
  ): Promise<SshRunResult>
}

/** The file the seed keeps in the remote directory while it extracts. */
export const REMOTE_SEED_MARKER = '.loopzero-seeding'

/** Largest archive {@link seedRemoteWorkspace} sends. */
export const DEFAULT_MAX_SEED_BYTES = 256 * 1024 * 1024

const SEED_TIMEOUT_MS = 10 * 60_000
const STATE_TIMEOUT_MS = 60_000

/** Prints `partial` (an earlier seed was cut off), `empty` or `kept`, creating the directory. */
const SEED_STATE_SCRIPT = [
  'd=$1',
  'mkdir -p -- "$d" || exit 70',
  `if [ -e "$d/${REMOTE_SEED_MARKER}" ]; then echo partial`,
  'elif [ -z "$(ls -A -- "$d")" ]; then echo empty',
  'else echo kept; fi',
].join('\n')

/** Extracts the tar archive on stdin into `$1`, with the marker present until it succeeds. */
const SEED_EXTRACT_SCRIPT = [
  'd=$1',
  `: > "$d/${REMOTE_SEED_MARKER}" || exit 70`,
  'tar -xf - -C "$d" || exit 71',
  `rm -f -- "$d/${REMOTE_SEED_MARKER}"`,
].join('\n')

/** Copying the local workspace into a remote sandbox failed. Carries the `step` that failed. */
export class RemoteWorkspaceSeedError extends LoopZeroAgentError {
  override readonly name = 'RemoteWorkspaceSeedError'
  override readonly code = 'sandbox_remote_seed_error' as const
  readonly step: 'archive' | 'state' | 'extract'
  constructor(step: 'archive' | 'state' | 'extract', detail: string) {
    super(`seeding the remote workspace failed at ${step}: ${detail}`, {
      code: 'sandbox_remote_seed_error',
      isRetryable: step !== 'archive',
    })
    this.step = step
  }
}

/** Options of {@link seedRemoteWorkspace}. */
export interface SeedRemoteWorkspaceOptions {
  /** Largest archive sent. Default 256 MiB; a larger workspace is refused. */
  readonly maxBytes?: number
  /** Builds the tar archive of `localDir` (tests). Default: the `tar` binary on `PATH`. */
  readonly archive?: (localDir: string, maxBytes: number) => Buffer
}

/**
 * Copies `localDir` into the channel's remote working directory when that directory is empty, or
 * when an earlier seed did not finish. Returns `seeded` when it copied and `kept` when the remote
 * directory already held a workspace, which is then left as it is.
 */
export async function seedRemoteWorkspace(
  channel: RemoteShellChannel,
  localDir: string,
  options: SeedRemoteWorkspaceOptions = {},
): Promise<'seeded' | 'kept'> {
  if (!isAbsolute(localDir) || !statSync(localDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new RemoteWorkspaceSeedError('archive', `${localDir} is not an absolute directory`)
  }
  const dir = channel.remoteWorkDir
  const state = await channel.runShellScript(SEED_STATE_SCRIPT, [dir], {
    timeoutMs: STATE_TIMEOUT_MS,
    maxOutputBytes: 4096,
  })
  if (state.code !== 0 || state.timedOut) {
    throw new RemoteWorkspaceSeedError('state', failure(channel, state))
  }
  const verdict = state.stdout.trim()
  if (verdict === 'kept') return 'kept'
  if (verdict !== 'empty' && verdict !== 'partial') {
    throw new RemoteWorkspaceSeedError(
      'state',
      `${channel.describe()} answered ${JSON.stringify(verdict)}`,
    )
  }
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SEED_BYTES
  const archive = (options.archive ?? tarArchive)(localDir, maxBytes)
  const extracted = await channel.runShellScript(SEED_EXTRACT_SCRIPT, [dir], {
    timeoutMs: SEED_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    input: archive,
  })
  if (extracted.code !== 0 || extracted.timedOut) {
    throw new RemoteWorkspaceSeedError('extract', failure(channel, extracted))
  }
  return 'seeded'
}

/** A tar archive of `localDir`'s contents, `.git` entries and a stray seed marker left out. */
export function tarArchive(localDir: string, maxBytes: number): Buffer {
  const result = spawnSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- tar is the host's own archiver, found on PATH as the ssh and openshell clients are
    'tar',
    ['-C', localDir, '--exclude=.git', `--exclude=${REMOTE_SEED_MARKER}`, '-cf', '-', '.'],
    { maxBuffer: maxBytes, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } },
  )
  if (result.error !== undefined) {
    const tooLarge = (result.error as NodeJS.ErrnoException).code === 'ENOBUFS'
    throw new RemoteWorkspaceSeedError(
      'archive',
      tooLarge
        ? `${localDir} archives to more than ${String(maxBytes)} bytes`
        : `tar could not run: ${result.error.message}`,
    )
  }
  if (result.status !== 0) {
    throw new RemoteWorkspaceSeedError(
      'archive',
      `tar exited with ${String(result.status)}: ${result.stderr.toString('utf8').trim() || 'no stderr'}`,
    )
  }
  return result.stdout
}

function failure(channel: RemoteShellChannel, r: SshRunResult): string {
  if (r.timedOut) return `${channel.describe()} timed out`
  return `${channel.describe()} exited with ${String(r.code)}: ${r.stderr.trim() || 'no stderr'}`
}
