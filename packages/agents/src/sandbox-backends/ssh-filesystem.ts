/**
 * `SshFilesystem`: a `FilesystemBackend` over the same SSH target an `SshSandbox` runs commands on,
 * so an agent's file tools (`read_file`, `write_file`, `edit_file`, `list_dir`) and its shell see one
 * workspace: the remote working directory. Built on a {@link RemoteShellChannel} in place of a
 * target, it reaches the working directory of an `OpenShellSandbox` or a `CrabboxSandbox` the same way.
 *
 * Every operation is one `ssh` invocation (or one call of the channel) running a POSIX `sh` script
 * on the remote host. Paths are
 * confined to the remote working directory twice. Locally, an absolute path, a NUL byte or a `..`
 * that climbs out is refused before anything is sent. Remotely, the deepest existing ancestor of the
 * target is resolved with `realpath`, so a symlink (dangling or not) that leads outside is refused
 * too. Both raise `FilesystemSecurityError`. The remote check and the use that follows are two steps,
 * the same accepted time-of-check gap as the SDK's `LocalFilesystem`.
 *
 * Content travels as raw bytes over the channel, never through a shell argument, so any byte
 * survives the round trip; `readFile` decodes UTF-8 as the contract requires, and a binary file
 * reads with its NUL bytes intact for the caller to detect. A file larger than `maxFileBytes`
 * (default 5 MiB, the `read_file` tool's own limit) is refused on read. A write lands in a temporary
 * file beside the target and is renamed over it.
 *
 * `mtimeMs` has the remote `stat`'s precision: nanoseconds with GNU coreutils, whole seconds with
 * BusyBox. On a BusyBox host two writes within one second carry the same `mtimeMs`, so the
 * stale-write guard cannot tell them apart.
 *
 * `list` reads each entry's metadata in the same round trip, and a `stat` of one of those entries
 * within two seconds is answered from it once, so `list_dir` does not open one connection per entry.
 * A write clears those answers.
 *
 * @public
 */

import { posix } from 'node:path'

import {
  FileNotFoundError,
  FilesystemBackend,
  FilesystemError,
  FilesystemSecurityError,
  StaleFileError,
} from 'loopzero-sdk/filesystem'
import type { FileStat, WriteFileOptions } from 'loopzero-sdk/filesystem'
import { shellEscapePosix } from 'loopzero-sdk/sandbox'

import type { RemoteShellChannel } from './remote-workspace.js'
import { describeSshTarget, normalizeSshTarget, runSsh } from './ssh-sandbox.js'
import type { SshRunResult, SshSpawn, SshTarget } from './ssh-sandbox.js'

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000
const LIST_STAT_TTL_MS = 2_000

/** Exit statuses of {@link REMOTE_FILESYSTEM_SCRIPT}; anything else is an I/O failure. */
const EXIT = {
  notFound: 73,
  security: 74,
  wrongKind: 75,
  tooLarge: 76,
} as const

/**
 * `$1` operation, `$2` remote working directory, `$3` path relative to it (already checked
 * lexically), `$4` the read limit in bytes, `$5` the destination of a `rename`, relative and checked
 * the same way. `confine` resolves a path's deepest existing ancestor and refuses one that leads
 * outside; it runs on `$3` for every operation and on `$5` for a `rename`. Prints a stat line as
 * `size|mtime|kind`, where kind is `d` (directory), `f` (regular file) or `o` (anything else).
 */
export const REMOTE_FILESYSTEM_SCRIPT = [
  'op=$1; rel=$3',
  `rb=$(realpath "$2") || { echo "remote working directory $2 is not reachable" >&2; exit 70; }`,
  'confine() {',
  '  t="$rb/$1"; a=$t',
  '  while [ ! -e "$a" ] && [ ! -L "$a" ]; do a=$(dirname "$a"); done',
  `  ra=$(realpath "$a") || { echo "cannot resolve $a" >&2; exit ${String(EXIT.security)}; }`,
  `  case "$ra" in "$rb"|"$rb"/*) ;; *) echo "path resolves outside the remote working directory" >&2; exit ${String(EXIT.security)};; esac`,
  '}',
  'confine "$rel"',
  'kind() { if [ -d "$1" ]; then echo d; elif [ -f "$1" ]; then echo f; else echo o; fi; }',
  // GNU stat prints %.9Y with nanoseconds; BusyBox prints whole seconds for it.
  'statline() { printf "%s|%s|%s\\n" "$(stat -L -c %s "$1")" "$(stat -L -c %.9Y "$1")" "$(kind "$1")"; }',
  'case "$op" in',
  `  stat) [ -e "$t" ] || exit ${String(EXIT.notFound)}; statline "$t" ;;`,
  `  read) [ -e "$t" ] || exit ${String(EXIT.notFound)}; [ -f "$t" ] || exit ${String(EXIT.wrongKind)}`,
  `    [ "$(stat -L -c %s "$t")" -le "$4" ] || exit ${String(EXIT.tooLarge)}; exec cat "$t" ;;`,
  `  write) [ -d "$t" ] && exit ${String(EXIT.wrongKind)}; d=$(dirname "$t"); mkdir -p "$d" || exit 70`,
  '    tmp="$d/.loopzero-write.$$"; if cat > "$tmp" && mv -f "$tmp" "$t"; then statline "$t"; else rm -f "$tmp"; exit 70; fi ;;',
  `  list) [ -e "$t" ] || exit ${String(EXIT.notFound)}; [ -d "$t" ] || exit ${String(EXIT.wrongKind)}`,
  '    for f in "$t"/* "$t"/.[!.]* "$t"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue',
  '      printf "%s\\0%s\\0" "${f##*/}" "$(statline "$f")"; done ;;',
  `  delete) [ -e "$t" ] || [ -L "$t" ] || exit ${String(EXIT.notFound)}; [ -d "$t" ] && exit ${String(EXIT.wrongKind)}; rm -f "$t" || exit 70 ;;`,
  `  rename) src=$t; [ -e "$src" ] || exit ${String(EXIT.notFound)}; [ -f "$src" ] || exit ${String(EXIT.wrongKind)}`,
  `    confine "$5"; [ -d "$t" ] && exit ${String(EXIT.wrongKind)}; mkdir -p "$(dirname "$t")" || exit 70; mv -f "$src" "$t" || exit 70 ;;`,
  '  *) echo "unknown operation $op" >&2; exit 70 ;;',
  'esac',
].join('\n')

/** Configuration for {@link SshFilesystem}: an SSH target, or the channel of a remote sandbox. */
export type SshFilesystemConfig = SshFilesystemLimits &
  (
    | {
        /** The same target the `SshSandbox` uses; `remoteWorkDir` is the boundary. */
        readonly target: SshTarget
        /** Replaces `child_process.spawn` (tests). */
        readonly spawn?: SshSpawn
      }
    | {
        /** The sandbox whose shell the tools share, such as an `OpenShellSandbox`; its `remoteWorkDir` is the boundary. */
        readonly channel: RemoteShellChannel
      }
  )

/** The limits every {@link SshFilesystemConfig} takes. */
export interface SshFilesystemLimits {
  /** Every write throws `FilesystemReadOnlyError`. Default false. */
  readonly readOnly?: boolean
  /** Largest file `readFile` returns. Default 5 MiB. */
  readonly maxFileBytes?: number
  /** Deadline of one operation. Default 30 s. */
  readonly timeoutMs?: number
}

/** A word of letters, digits, `_` and `-` passes as it is (the operation, the byte limit); anything else is quoted. */
function quoteUnlessPlain(word: string): string {
  return /^[\w-]+$/.test(word) ? word : shellEscapePosix(word)
}

/** The channel of a plain SSH target: one `ssh` invocation per script. */
function sshChannel(target: SshTarget, spawnSsh: SshSpawn | undefined): RemoteShellChannel {
  return {
    remoteWorkDir: target.remoteWorkDir,
    describe: () => describeSshTarget(target),
    runShellScript: (script, args, opts) =>
      runSsh(
        target,
        ['sh -c', shellEscapePosix(script), 'loopzero-fs', ...args.map(quoteUnlessPlain)].join(' '),
        // Every operation closes stdin: a read or a stat has nothing to send.
        { ...opts, input: opts.input ?? Buffer.alloc(0) },
        ...(spawnSsh === undefined ? [] : [spawnSsh]),
      ),
  }
}

interface CachedStat {
  readonly stat: FileStat
  readonly until: number
}

/** A `FilesystemBackend` whose files live in the remote working directory of an SSH target. */
export class SshFilesystem extends FilesystemBackend {
  private readonly channel: RemoteShellChannel
  private readonly maxFileBytes: number
  private readonly timeoutMs: number
  private readonly listed = new Map<string, CachedStat>()

  constructor(config: SshFilesystemConfig) {
    const channel =
      'channel' in config
        ? config.channel
        : sshChannel(normalizeSshTarget(config.target), config.spawn)
    super({ basePath: channel.remoteWorkDir, readOnly: config.readOnly ?? false })
    this.channel = channel
    this.maxFileBytes = config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** `user@host:port:dir`, or the channel's own description. Carries no secret. */
  describe(): string {
    return this.channel.describe()
  }

  async readFile(path: string): Promise<string> {
    const rel = this.relative(path)
    const r = await this.run('read', rel, path, this.maxFileBytes)
    return r.stdoutBytes.toString('utf8')
  }

  async writeFile(path: string, content: string, opts?: WriteFileOptions): Promise<FileStat> {
    const rel = this.relative(path)
    this.assertWritable()
    if (opts?.expectedMtime !== undefined) {
      const current = await this.statFresh(rel, path).catch((error: unknown) => {
        // A file that does not exist yet cannot be stale.
        if (error instanceof FileNotFoundError) return undefined
        throw error
      })
      if (current !== undefined && current.mtimeMs !== opts.expectedMtime) {
        throw new StaleFileError(path, opts.expectedMtime, current.mtimeMs)
      }
    }
    this.listed.clear()
    const r = await this.run('write', rel, path, 0, { input: Buffer.from(content, 'utf8') })
    return parseStat(r.stdout, path)
  }

  /** The file's raw bytes, in a fresh array, for the tools that read binary content. */
  async readFileBytes(path: string): Promise<Uint8Array> {
    const rel = this.relative(path)
    const r = await this.run('read', rel, path, this.maxFileBytes)
    return new Uint8Array(r.stdoutBytes)
  }

  /** Deletes one file; a directory is refused, and a missing file is `FileNotFoundError`. */
  async deleteFile(path: string): Promise<void> {
    const rel = this.relative(path)
    this.assertWritable()
    this.listed.clear()
    await this.run('delete', rel, path, 0)
  }

  /**
   * Moves a file to `toPath`, creating its parents and replacing a file there. Both ends are
   * confined, lexically here and with `realpath` on the remote host; a missing source is
   * `FileNotFoundError` naming `fromPath`.
   */
  async rename(fromPath: string, toPath: string): Promise<void> {
    const from = this.relative(fromPath)
    const to = this.relative(toPath)
    this.assertWritable()
    this.listed.clear()
    await this.run('rename', from, fromPath, 0, { extra: [to] })
  }

  async stat(path: string): Promise<FileStat> {
    const rel = this.relative(path)
    const cached = this.listed.get(rel)
    if (cached !== undefined) {
      this.listed.delete(rel)
      if (cached.until >= Date.now()) return cached.stat
    }
    return this.statFresh(rel, path)
  }

  async list(path: string): Promise<string[]> {
    const rel = this.relative(path)
    const r = await this.run('list', rel, path, 0)
    const fields = r.stdout.split('\0')
    const names: string[] = []
    const until = Date.now() + LIST_STAT_TTL_MS
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const name = fields[i] ?? ''
      names.push(name)
      const child = rel === '.' ? name : `${rel}/${name}`
      this.listed.set(child, {
        stat: parseStat(fields[i + 1] ?? '', posix.join(path, name)),
        until,
      })
    }
    return names.sort((a, b) => a.localeCompare(b))
  }

  private async statFresh(rel: string, path: string): Promise<FileStat> {
    return parseStat((await this.run('stat', rel, path, 0)).stdout, path)
  }

  /**
   * The path relative to the remote working directory, normalized, or `FilesystemSecurityError` for
   * an absolute path, a NUL byte, or a `..` that leaves the directory.
   */
  private relative(path: string): string {
    if (path.includes('\0'))
      throw new FilesystemSecurityError(`path contains a NUL byte: ${JSON.stringify(path)}`)
    if (path.startsWith('/')) {
      throw new FilesystemSecurityError(
        `absolute path refused; paths are relative to ${this.channel.remoteWorkDir}: ${path}`,
      )
    }
    let rel = posix.normalize(path === '' ? '.' : path)
    while (rel.length > 1 && rel.endsWith('/')) rel = rel.slice(0, -1)
    if (rel === '..' || rel.startsWith('../')) {
      throw new FilesystemSecurityError(
        `path escapes the remote working directory ${this.channel.remoteWorkDir}: ${path}`,
      )
    }
    return rel
  }

  private async run(
    op: string,
    rel: string,
    path: string,
    maxBytes: number,
    more: { readonly input?: Buffer; readonly extra?: readonly string[] } = {},
  ): Promise<SshRunResult> {
    const { input, extra = [] } = more
    let r: SshRunResult
    try {
      r = await this.channel.runShellScript(
        REMOTE_FILESYSTEM_SCRIPT,
        [op, this.channel.remoteWorkDir, rel, String(maxBytes), ...extra],
        {
          timeoutMs: this.timeoutMs,
          maxOutputBytes: Math.max(maxBytes, 4 * 1024 * 1024),
          // Every operation closes stdin: a read or a stat has nothing to send.
          input: input ?? Buffer.alloc(0),
        },
      )
    } catch (error) {
      throw new FilesystemError(path, error)
    }
    if (r.code === 0 && !r.timedOut) return r
    throw this.errorOf(r, op, path)
  }

  private errorOf(r: SshRunResult, op: string, path: string): Error {
    const reason = r.stderr.trim() || 'no stderr'
    if (r.timedOut)
      return new FilesystemError(
        path,
        new Error(`${op} on ${this.describe()} timed out after ${String(this.timeoutMs)} ms`),
      )
    switch (r.code) {
      case EXIT.notFound:
        return new FileNotFoundError(path)
      case EXIT.security:
        return new FilesystemSecurityError(`${path}: ${reason}`)
      case EXIT.wrongKind:
        return new FilesystemError(
          path,
          new Error(op === 'list' ? 'not a directory' : 'not a regular file'),
        )
      case EXIT.tooLarge:
        return new FilesystemError(
          path,
          new Error(`larger than ${String(this.maxFileBytes)} bytes`),
        )
      default:
        return new FilesystemError(
          path,
          new Error(`${op} on ${this.describe()} failed (exit ${String(r.code)}): ${reason}`),
        )
    }
  }
}

function parseStat(line: string, path: string): FileStat {
  const fields = line.trim().split('|')
  const [size, mtime, kind] = fields
  const sizeBytes = Number(size)
  const mtimeSeconds = Number(mtime)
  if (fields.length !== 3 || !Number.isFinite(sizeBytes) || !Number.isFinite(mtimeSeconds)) {
    throw new FilesystemError(
      path,
      new Error(`unreadable remote stat line: ${JSON.stringify(line)}`),
    )
  }
  return {
    size: sizeBytes,
    mtimeMs: Math.round(mtimeSeconds * 1000),
    isFile: kind === 'f',
    isDirectory: kind === 'd',
  }
}
