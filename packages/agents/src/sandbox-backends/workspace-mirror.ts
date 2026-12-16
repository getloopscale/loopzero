/**
 * `WorkspaceMirror`: a local directory that stays the source of truth while commands run in a
 * sandbox on another machine, the `mirror` workspace mode of OpenClaw's OpenShell backend. Around
 * each command it
 *
 * 1. copies the local directory into a private snapshot (regular files with their permission bits,
 *    and directories; links and special files are left out),
 * 2. empties the remote directory and extracts the snapshot there,
 * 3. runs the command,
 * 4. downloads the remote directory and reconciles it with the local one, path by path, against the
 *    snapshot: a path only the sandbox changed takes the sandbox's version (added, edited, deleted),
 *    a path only the host changed keeps the host's, and a path both changed differently keeps the
 *    host's and is reported as a {@link MirrorConflict}, with the sandbox's file saved aside.
 *
 * `.git` at every depth and `hooks` and `git-hooks` at the root never cross in either direction, so
 * the repository's history, credentials and hook code stay on this machine. Links, sockets and other
 * special files are never created on either side, and a host one is never replaced. Each direction
 * is bounded by `maxBytes`. A file is published through a staging directory beside it and installed
 * with a no-replace hard link, so an editor that saves the same file meanwhile keeps its save.
 * Mirrored commands on the same local directory run one at a time within this process.
 *
 * @public
 */

import { chmod, copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import type { ExecuteResult } from 'loopzero-sdk/sandbox'

import { isMirrorExcluded, readMirrorArchive, WorkspaceMirrorError } from './mirror-archive.js'
import { localEntryAt, messageOf, MirrorMerge } from './mirror-merge.js'
import type { BaseEntry, MirrorConflict, Snapshot } from './mirror-merge.js'
import { DEFAULT_MAX_SEED_BYTES, tarArchive } from './remote-workspace.js'
import type { RemoteShellChannel } from './remote-workspace.js'

const TRANSFER_TIMEOUT_MS = 10 * 60_000

/** Empties the remote directory (never following it when it is a link) and extracts stdin into it. */
const PUSH_SCRIPT = [
  'd=$1',
  'case "$d" in /*) ;; *) echo "remote directory is not absolute: $d" >&2; exit 64 ;; esac',
  'if [ -L "$d" ]; then echo "remote directory is a symlink: $d" >&2; exit 65; fi',
  'mkdir -p -- "$d" || exit 70',
  'rm -rf -- "$d"/* "$d"/.[!.]* "$d"/..?* || exit 72',
  'umask 000',
  'tar -xpf - -C "$d" || exit 71',
].join('\n')

/** Writes a tar archive of the remote directory to stdout, `.git` left out at every depth. */
const PULL_SCRIPT = [
  'd=$1',
  'if [ -L "$d" ] || [ ! -d "$d" ]; then echo "remote directory is missing or a symlink: $d" >&2; exit 65; fi',
  'cd -- "$d" || exit 70',
  'exec tar -cf - --exclude=.git .',
].join('\n')

/** Options of {@link WorkspaceMirror}. */
export interface WorkspaceMirrorOptions {
  /** The sandbox's shell; its `remoteWorkDir` is the remote copy. */
  readonly channel: RemoteShellChannel
  /** Absolute local directory that stays the source of truth. */
  readonly localDir: string
  /** Largest workspace copied in either direction. Default 256 MiB. */
  readonly maxBytes?: number
  /** Directory the sandbox's side of a conflict is saved under. Default: the OS temporary directory. */
  readonly recoveryDir?: string
}

/** What {@link WorkspaceMirror.around} returns: the command's value and the conflicts of the copy back. */
export interface MirrorOutcome<T> {
  readonly value: T
  readonly conflicts: readonly MirrorConflict[]
}

function savedAt(copy: string | undefined): string {
  return copy === undefined ? '' : '; the sandbox version was saved at ' + copy
}

/** The copy back found paths both sides changed. The host kept its versions; `result` is the command's. */
export class WorkspaceMirrorConflictError extends LoopZeroAgentError {
  override readonly name = 'WorkspaceMirrorConflictError'
  override readonly code = 'sandbox_mirror_conflict' as const
  readonly conflicts: readonly MirrorConflict[]
  readonly result: ExecuteResult | undefined
  constructor(
    conflicts: readonly MirrorConflict[],
    options: { result?: ExecuteResult; cause?: unknown } = {},
  ) {
    const listed = conflicts
      .map((c) => `${JSON.stringify(c.path)} (${c.reason}${savedAt(c.sandboxCopy)})`)
      .join('; ')
    const exit =
      options.result === undefined
        ? ''
        : ` The command exited with ${String(options.result.exitCode)}.`
    super(`mirror conflict, kept the host version of ${listed}.${exit}`, {
      code: 'sandbox_mirror_conflict',
      isRetryable: false,
      ...(options.cause === undefined ? {} : { cause: options.cause }),
    })
    this.conflicts = conflicts
    this.result = options.result
  }
}

const queues = new Map<string, Promise<unknown>>()

/**
 * Resolves keys one at a time, in call order. A queue slot is taken only once the key is known, so
 * without this a later call whose `realpath` answered first would run first.
 */
let keyLookups: Promise<unknown> = Promise.resolve()
function inCallOrder<T>(lookup: () => Promise<T>): Promise<T> {
  const result = keyLookups.then(lookup, lookup)
  keyLookups = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

/** Runs `task` after every earlier task of `key` settled. An earlier failure went to its own caller. */
async function exclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(
    () => undefined,
    () => undefined,
  )
  queues.set(key, tail)
  try {
    return await run
  } finally {
    if (queues.get(key) === tail) queues.delete(key)
  }
}

/**
 * Keeps `localDir` as the source of truth for a sandbox reached through `channel`; see the module
 * documentation for what is copied and how conflicts resolve.
 */
export class WorkspaceMirror {
  readonly localDir: string
  private readonly channel: RemoteShellChannel
  private readonly maxBytes: number
  private readonly recoveryDir: string

  constructor(options: WorkspaceMirrorOptions) {
    if (!isAbsolute(options.localDir)) {
      throw new WorkspaceMirrorError('snapshot', `${options.localDir} is not an absolute path`)
    }
    this.localDir = options.localDir
    this.channel = options.channel
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_SEED_BYTES
    this.recoveryDir = options.recoveryDir ?? tmpdir()
  }

  /**
   * Uploads the local directory, runs `run`, and copies the sandbox's changes back, even when `run`
   * throws. Throws {@link WorkspaceMirrorError} when a copy fails (an upload failure means `run`
   * never ran) and {@link WorkspaceMirrorConflictError} when `run` threw and the copy back also
   * found conflicts; otherwise the conflicts are returned beside the value.
   */
  async around<T>(run: () => Promise<T>): Promise<MirrorOutcome<T>> {
    let key: string
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's own mirrored directory
      key = await inCallOrder(() => realpath(this.localDir))
    } catch (error) {
      throw new WorkspaceMirrorError('snapshot', `${this.localDir}: ${messageOf(error)}`, {
        cause: error,
      })
    }
    return exclusive(key, async () => {
      const snapshot = await takeSnapshot(this.localDir, this.maxBytes)
      try {
        await this.upload(snapshot)
        let value: T
        try {
          value = await run()
        } catch (error) {
          let conflicts: readonly MirrorConflict[]
          try {
            conflicts = await this.pull(snapshot)
          } catch (pullError) {
            throw new AggregateError(
              [error, pullError],
              `${messageOf(error)}; copying the sandbox workspace back also failed: ${messageOf(pullError)}`,
            )
          }
          if (conflicts.length > 0)
            throw new WorkspaceMirrorConflictError(conflicts, { cause: error })
          throw error
        }
        return { value, conflicts: await this.pull(snapshot) }
      } finally {
        await rm(snapshot.stageDir, { recursive: true, force: true })
      }
    })
  }

  private async upload(snapshot: Snapshot): Promise<void> {
    let archive: Buffer
    try {
      archive = tarArchive(snapshot.root, this.maxBytes)
    } catch (error) {
      throw new WorkspaceMirrorError('upload', messageOf(error), { cause: error })
    }
    const r = await this.channel.runShellScript(PUSH_SCRIPT, [this.channel.remoteWorkDir], {
      timeoutMs: TRANSFER_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024,
      input: archive,
    })
    if (r.timedOut || r.code !== 0) {
      throw new WorkspaceMirrorError(
        'upload',
        r.timedOut
          ? `${this.channel.describe()} timed out`
          : `${this.channel.describe()} exited with ${String(r.code)}: ${r.stderr.trim() || 'no stderr'}`,
      )
    }
  }

  private async pull(snapshot: Snapshot): Promise<readonly MirrorConflict[]> {
    const r = await this.channel.runShellScript(PULL_SCRIPT, [this.channel.remoteWorkDir], {
      timeoutMs: TRANSFER_TIMEOUT_MS,
      maxOutputBytes: this.maxBytes,
    })
    if (r.timedOut || r.code !== 0) {
      throw new WorkspaceMirrorError(
        'download',
        r.timedOut
          ? `${this.channel.describe()} timed out`
          : `${this.channel.describe()} exited with ${String(r.code)}: ${r.stderr.trim() || 'no stderr'}`,
      )
    }
    if (r.stdoutBytes.length > this.maxBytes) {
      throw new WorkspaceMirrorError(
        'download',
        `${this.channel.describe()} sent more than ${String(this.maxBytes)} bytes; nothing was copied back`,
      )
    }
    const remote = readMirrorArchive(r.stdoutBytes)
    const merge = new MirrorMerge(this.localDir, snapshot, remote, this.recoveryDir)
    return await merge.apply()
  }
}

/** Copies `localDir` into a private directory and records what it holds. */
async function takeSnapshot(localDir: string, maxBytes: number): Promise<Snapshot> {
  const stageDir = await mkdtemp(join(tmpdir(), 'loopzero-mirror-'))
  const root = join(stageDir, 'workspace')
  const entries = new Map<string, BaseEntry>()
  let total = 0
  const walk = async (relative: string, depth: number): Promise<void> => {
    const directory = relative === '' ? localDir : join(localDir, relative)
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the mirrored directory
    for (const name of (await readdir(directory)).sort((a, b) => a.localeCompare(b))) {
      if (isMirrorExcluded(name, depth)) continue
      const path = relative === '' ? name : `${relative}/${name}`
      const source = join(localDir, path)
      const target = join(root, path)
      const entry = await localEntryAt(source)
      if (entry?.kind === 'dir') {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private snapshot
        await mkdir(target)
        entries.set(path, { kind: 'dir' })
        await walk(path, depth + 1)
      } else if (entry?.kind === 'file') {
        await copyFile(source, target)
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private snapshot
        await chmod(target, entry.mode)
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private snapshot
        total += (await stat(target)).size
        if (total > maxBytes) {
          throw new WorkspaceMirrorError(
            'snapshot',
            `${localDir} holds more than ${String(maxBytes)} bytes of files`,
          )
        }
        entries.set(path, entry)
      }
    }
  }
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private snapshot
    await mkdir(root)
    await walk('', 0)
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true })
    if (error instanceof WorkspaceMirrorError) throw error
    throw new WorkspaceMirrorError('snapshot', `${localDir}: ${messageOf(error)}`, { cause: error })
  }
  return { stageDir, root, entries }
}
