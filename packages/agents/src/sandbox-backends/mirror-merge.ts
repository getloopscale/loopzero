/**
 * The copy back of a mirrored command: the three-way reconciliation of the snapshot taken before the
 * command, the archive the sandbox sent after it, and the host directory as it is now. See
 * `WorkspaceMirror` for the rules.
 */

import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { MIRROR_STAGE_PREFIX, WorkspaceMirrorError } from './mirror-archive.js'
import type { ArchiveEntry } from './mirror-archive.js'

/** One path both sides changed differently. The host's version was kept. */
export interface MirrorConflict {
  /** Workspace-relative POSIX path. */
  readonly path: string
  /** What each side did. */
  readonly reason: string
  /** Where the sandbox's file was saved, when it was a regular file. */
  readonly sandboxCopy?: string
}

export type BaseEntry = { readonly kind: 'file'; readonly mode: number } | { readonly kind: 'dir' }
export type LocalEntry =
  | { readonly kind: 'file'; readonly mode: number }
  | { readonly kind: 'dir' | 'other' }

export interface Snapshot {
  readonly stageDir: string
  readonly root: string
  readonly entries: ReadonlyMap<string, BaseEntry>
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

export async function localEntryAt(file: string): Promise<LocalEntry | undefined> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path under the mirrored directory
    const s = await lstat(file)
    if (s.isFile()) return { kind: 'file', mode: s.mode & 0o777 }
    return { kind: s.isDirectory() ? 'dir' : 'other' }
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
}

async function bytesOf(file: string): Promise<Buffer> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path under the mirrored directory or its snapshot
  return readFile(file)
}

function keptNote(conflicts: number): string {
  return conflicts > 0 ? '; ' + String(conflicts) + ' conflict(s) kept the host version' : ''
}

function depthOf(path: string): number {
  return path.split('/').length
}

/** One copy back: the three-way reconciliation of the snapshot, the sandbox and the host. */
export class MirrorMerge {
  private readonly conflicts: MirrorConflict[] = []
  private readonly failures: { path: string; error: unknown }[] = []
  /** Paths whose host entry this copy back removed, so their snapshot version no longer applies. */
  private readonly retired = new Set<string>()
  /** Paths whose host entry blocks the sandbox's; their children conflict too. */
  private readonly blocked = new Set<string>()
  private recoveryRoot: string | undefined

  constructor(
    private readonly localDir: string,
    private readonly snapshot: Snapshot,
    private readonly remote: ReadonlyMap<string, ArchiveEntry>,
    private readonly recoveryDir: string,
  ) {}

  async apply(): Promise<readonly MirrorConflict[]> {
    const changed: string[] = []
    for (const path of new Set([...this.snapshot.entries.keys(), ...this.remote.keys()])) {
      if (!(await this.remoteSameAsBase(path))) changed.push(path)
    }
    // Removals deepest first, so a directory is empty before it goes; creations shallowest first.
    for (const path of [...changed].sort((a, b) => depthOf(b) - depthOf(a))) {
      await this.guard(path, () => this.retire(path))
    }
    for (const path of [...changed].sort((a, b) => depthOf(a) - depthOf(b))) {
      await this.guard(path, () => this.install(path))
    }
    if (this.failures.length > 0) {
      const listed = this.failures.map((f) => `${f.path}: ${messageOf(f.error)}`).join('; ')
      throw new WorkspaceMirrorError(
        'apply',
        `${String(this.failures.length)} path(s) could not be copied back (${listed})${keptNote(this.conflicts.length)}`,
        {
          cause: new AggregateError(
            this.failures.map((f) => f.error),
            listed,
          ),
        },
      )
    }
    return this.conflicts
  }

  private async guard(path: string, step: () => Promise<void>): Promise<void> {
    try {
      await step()
    } catch (error) {
      this.failures.push({ path, error })
    }
  }

  private local(path: string): string {
    return join(this.localDir, path)
  }

  private base(path: string): BaseEntry | undefined {
    return this.retired.has(path) ? undefined : this.snapshot.entries.get(path)
  }

  private async remoteSameAsBase(path: string): Promise<boolean> {
    const r = this.remote.get(path)
    const b = this.snapshot.entries.get(path)
    if (r === undefined || b === undefined) return r === b
    if (r.kind !== b.kind) return false
    if (r.kind !== 'file' || b.kind !== 'file') return true
    return r.mode === b.mode && r.data.equals(await bytesOf(join(this.snapshot.root, path)))
  }

  /** Whether the host file at `file` is the snapshot's version of `path`. */
  private async fileIsBase(file: string, path: string): Promise<boolean> {
    const b = this.base(path)
    const l = await localEntryAt(file)
    if (b === undefined || l === undefined) return b === l
    if (b.kind !== l.kind) return false
    if (b.kind !== 'file' || l.kind !== 'file') return true
    if (b.mode !== l.mode) return false
    return (await bytesOf(file)).equals(await bytesOf(join(this.snapshot.root, path)))
  }

  private async localIsRemote(path: string, r: ArchiveEntry): Promise<boolean> {
    const l = await localEntryAt(this.local(path))
    if (l?.kind !== r.kind || r.kind === 'other') return false
    if (r.kind === 'dir') return true
    return (
      l.kind === 'file' && l.mode === r.mode && (await bytesOf(this.local(path))).equals(r.data)
    )
  }

  /** Whether every directory from the root down to `path`'s parent is a real directory on the host. */
  private async parentIsReal(path: string): Promise<boolean> {
    const parts = path.split('/').slice(0, -1)
    for (let depth = 1; depth <= parts.length; depth++) {
      if (this.blocked.has(parts.slice(0, depth).join('/'))) return false
      const entry = await localEntryAt(this.local(parts.slice(0, depth).join('/')))
      if (entry?.kind !== 'dir') return false
    }
    return true
  }

  private async conflict(path: string, reason: string, r?: ArchiveEntry): Promise<void> {
    let sandboxCopy: string | undefined
    if (r?.kind === 'file') {
      this.recoveryRoot ??= await mkdtemp(join(this.recoveryDir, 'loopzero-mirror-conflict-'))
      sandboxCopy = join(this.recoveryRoot, path)
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private recovery directory
      await mkdir(dirname(sandboxCopy), { recursive: true })
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the private recovery directory
      await writeFile(sandboxCopy, r.data, { mode: r.mode })
    }
    this.conflicts.push({ path, reason, ...(sandboxCopy === undefined ? {} : { sandboxCopy }) })
  }

  /** Removes the host entry the sandbox deleted or replaced with another kind, when the host left it alone. */
  private async retire(path: string): Promise<void> {
    const b = this.snapshot.entries.get(path)
    const r = this.remote.get(path)
    if (b === undefined || r?.kind === b.kind) return
    if (!(await this.parentIsReal(path))) return
    const l = await localEntryAt(this.local(path))
    if (l === undefined) {
      this.retired.add(path)
      return
    }
    if (b.kind === 'dir') {
      await this.retireDirectory(path, l, r)
      return
    }
    if (l.kind === 'file' && (await this.fileIsBase(this.local(path), path))) {
      if (r?.kind === 'other') {
        this.blocked.add(path)
        await this.conflict(
          path,
          'the sandbox replaced it with a link or special file, which is never copied; kept the host file',
        )
        return
      }
      await this.retireFile(path)
      return
    }
    if (r?.kind === 'dir') this.blocked.add(path)
    await this.conflict(
      path,
      r === undefined
        ? 'deleted in the sandbox and changed on the host'
        : 'replaced in the sandbox and changed on the host',
    )
  }

  private async retireDirectory(
    path: string,
    l: LocalEntry,
    r: ArchiveEntry | undefined,
  ): Promise<void> {
    if (l.kind !== 'dir') {
      if (r?.kind === 'file' && (await this.localIsRemote(path, r))) return
      if (r?.kind === 'file') this.blocked.add(path)
      await this.conflict(
        path,
        'the host replaced the directory, and the sandbox changed it too',
        r,
      )
      return
    }
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a directory under the mirrored one
      await rmdir(this.local(path))
      this.retired.add(path)
    } catch (error) {
      if (codeOf(error) !== 'ENOTEMPTY' && codeOf(error) !== 'EEXIST') throw error
      // It holds entries the sandbox never saw (host additions, `.git`, links): the directory stays.
      if (r?.kind !== 'file') return
      this.blocked.add(path)
      await this.conflict(
        path,
        'the sandbox replaced the directory with a file, but the host directory holds entries the sandbox did not see',
        r,
      )
      return
    }
  }

  private async retireFile(path: string): Promise<void> {
    const target = this.local(path)
    const stage = await mkdtemp(join(dirname(target), MIRROR_STAGE_PREFIX))
    const previous = join(stage, 'previous')
    let restorePending = false
    try {
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under the mirrored directory, moved into its staging directory
        await rename(target, previous)
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') throw error
        this.retired.add(path)
        return
      }
      restorePending = true
      if (await this.fileIsBase(previous, path)) {
        restorePending = false
        this.retired.add(path)
        return
      }
      // A host save landed between the check and the move: put it back.
      await installIfAbsent(previous, target)
      restorePending = false
      await this.conflict(
        path,
        'deleted in the sandbox and saved on the host while it was being copied back',
      )
      return
    } finally {
      if (!restorePending) await rm(stage, { recursive: true, force: true })
    }
  }

  /** Creates the directory or publishes the file the sandbox added or changed, unless the host changed it too. */
  private async install(path: string): Promise<void> {
    const r = this.remote.get(path)
    if (r === undefined || r.kind === 'other' || this.blocked.has(path)) return
    if (!(await this.parentIsReal(path))) {
      if (r.kind === 'dir') this.blocked.add(path)
      await this.conflict(path, 'its parent is not a directory on the host', r)
      return
    }
    const l = await localEntryAt(this.local(path))
    if (r.kind === 'dir') {
      if (l?.kind === 'dir') return
      if (l === undefined) {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a directory under the mirrored one
        await mkdir(this.local(path))
        return
      }
      this.blocked.add(path)
      await this.conflict(path, 'the sandbox made a directory where the host has a file or link')
      return
    }
    if (await this.localIsRemote(path, r)) return
    if (!(await this.fileIsBase(this.local(path), path))) {
      await this.conflict(path, 'changed on the host and in the sandbox', r)
      return
    }
    await this.publish(path, r)
  }

  private async publish(path: string, r: ArchiveEntry & { kind: 'file' }): Promise<void> {
    const target = this.local(path)
    const stage = await mkdtemp(join(dirname(target), MIRROR_STAGE_PREFIX))
    const ready = join(stage, 'ready')
    const previous = join(stage, 'previous')
    let restorePending = false
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the staging directory
      await writeFile(ready, r.data, { mode: r.mode })
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- inside the staging directory
      await chmod(ready, r.mode)
      if (this.base(path) === undefined) {
        if (await installIfAbsent(ready, target)) return
        if (await this.localIsRemote(path, r)) return
        await this.conflict(
          path,
          'created on the host while the sandbox version was being copied back',
          r,
        )
        return
      }
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file under the mirrored directory, moved into its staging directory
        await rename(target, previous)
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') throw error
        await this.conflict(
          path,
          'deleted on the host while the sandbox version was being copied back',
          r,
        )
        return
      }
      restorePending = true
      if (await this.fileIsBase(previous, path)) {
        restorePending = false
        if (await installIfAbsent(ready, target)) return
        if (await this.localIsRemote(path, r)) return
        await this.conflict(
          path,
          'saved on the host while the sandbox version was being copied back',
          r,
        )
        return
      }
      // A host save landed between the check and the move: put it back; a newer save wins outright.
      await installIfAbsent(previous, target)
      restorePending = false
      await this.conflict(
        path,
        'saved on the host while the sandbox version was being copied back',
        r,
      )
      return
    } finally {
      // A host version that could not be put back stays in the staging directory instead of being lost.
      if (!restorePending) await rm(stage, { recursive: true, force: true })
    }
  }
}

/** Gives `source` the name `target` unless `target` exists; false when it does. Never replaces. */
async function installIfAbsent(source: string, target: string): Promise<boolean> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- staging file and its destination under the mirrored directory
    await link(source, target)
    return true
  } catch (error) {
    const code = codeOf(error)
    if (code === 'EEXIST') return false
    if (
      code !== 'EPERM' &&
      code !== 'ENOTSUP' &&
      code !== 'EXDEV' &&
      code !== 'ENOSYS' &&
      code !== 'EMLINK'
    ) {
      throw error
    }
  }
  // A volume without hard links: the narrow check-then-rename is the best left.
  if ((await localEntryAt(target)) !== undefined) return false
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- staging file and its destination under the mirrored directory
  await rename(source, target)
  return true
}
