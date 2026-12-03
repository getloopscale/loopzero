/**
 * What the workspace mirror keeps out of both copies, and the reader of the tar archive the sandbox
 * sends back. The archive comes from a machine the agent controls, so it is parsed here instead of
 * being handed to a local `tar`: only names, modes and the bytes of regular files are taken from
 * it, a member whose name leaves the workspace fails the whole download, and links and special
 * files are recorded as present but never created.
 */

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** The steps of a mirrored command that can fail on their own. */
export type WorkspaceMirrorStep = 'snapshot' | 'upload' | 'download' | 'apply'

/** A mirrored command could not copy the workspace to the sandbox or back. Carries the `step`. */
export class WorkspaceMirrorError extends LoopZeroAgentError {
  override readonly name = 'WorkspaceMirrorError'
  override readonly code = 'sandbox_mirror_error' as const
  readonly step: WorkspaceMirrorStep
  constructor(step: WorkspaceMirrorStep, detail: string, options: { cause?: unknown } = {}) {
    super(`mirroring the workspace failed at ${step}: ${detail}`, {
      code: 'sandbox_mirror_error',
      // a snapshot or apply failure is a local filesystem problem the same call repeats
      isRetryable: step === 'upload' || step === 'download',
      ...(options.cause === undefined ? {} : { cause: options.cause }),
    })
    this.step = step
  }
}

/** Names left out at the workspace root only: hook code the host trusts. */
const ROOT_ONLY_EXCLUDES = new Set(['hooks', 'git-hooks'])
/** The prefix of the staging directories the mirror creates beside a file it publishes. */
export const MIRROR_STAGE_PREFIX = '.loopzero-mirror-'

/**
 * Whether the mirror leaves the entry `name` at `depth` (0 is the workspace root) out of both
 * copies: `.git` at every depth, `hooks` and `git-hooks` at the root, compared without case so a
 * case-insensitive volume cannot smuggle `.GIT` across, and the mirror's own staging directories.
 */
export function isMirrorExcluded(name: string, depth: number): boolean {
  const lower = name.toLowerCase()
  if (lower === '.git' || name.startsWith(MIRROR_STAGE_PREFIX)) return true
  return depth === 0 && ROOT_ONLY_EXCLUDES.has(lower)
}

/** Whether any segment of the workspace-relative `path` is excluded. */
function isMirrorExcludedPath(path: string): boolean {
  return path.split('/').some((part, depth) => isMirrorExcluded(part, depth))
}

/** One entry of the workspace as the sandbox sent it. `other` is a link or special file, never created. */
export type ArchiveEntry =
  | { readonly kind: 'file'; readonly mode: number; readonly data: Buffer }
  | { readonly kind: 'dir' }
  | { readonly kind: 'other' }

const BLOCK = 512

function field(header: Buffer, start: number, length: number): string {
  const raw = header.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8')
}

function octal(header: Buffer, start: number, length: number, what: string): number {
  const text = field(header, start, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw unreadable(`${what} ${JSON.stringify(text)} is not octal`)
  return Number.parseInt(text, 8)
}

function unreadable(detail: string): WorkspaceMirrorError {
  return new WorkspaceMirrorError('download', `the sandbox archive is unreadable: ${detail}`)
}

function checksumMatches(header: Buffer): boolean {
  const recorded = octal(header, 148, 8, 'checksum')
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0)
  return sum === recorded
}

/** The values of a pax extended header, `<length> <key>=<value>\n` records. */
function paxValues(data: Buffer): Map<string, string> {
  const values = new Map<string, string>()
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(data.subarray(offset, space).toString('utf8'), 10)
    if (!Number.isInteger(length) || length <= 0) throw unreadable('a pax record has no length')
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals > 0) values.set(record.slice(0, equals), record.slice(equals + 1))
    offset += length
  }
  return values
}

/**
 * The workspace-relative form of an archive member name, or `''` for the root itself. A name that
 * is absolute, climbs with `..` or carries a NUL fails the download: a well-formed `tar -cf - .`
 * never writes one.
 */
function memberPath(name: string): string {
  if (name.startsWith('/') || name.includes('\0')) {
    throw unreadable(`member ${JSON.stringify(name)} is not relative to the workspace`)
  }
  const parts = name.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.includes('..')) {
    throw unreadable(`member ${JSON.stringify(name)} climbs out of the workspace`)
  }
  return parts.join('/')
}

function kindOf(type: string, header: Buffer, data: Buffer): ArchiveEntry {
  if (type === '0' || type === '\0' || type === '' || type === '7') {
    return { kind: 'file', mode: octal(header, 100, 8, 'mode') & 0o777, data }
  }
  if (type === '5') return { kind: 'dir' }
  return { kind: 'other' }
}

/**
 * Reads a ustar, GNU or pax tar archive into workspace-relative entries, leaving out what
 * {@link isMirrorExcluded} names and adding the directories a member implies. Throws
 * {@link WorkspaceMirrorError} at step `download` on any malformed or escaping member.
 */
export function readMirrorArchive(archive: Buffer): Map<string, ArchiveEntry> {
  const entries = new Map<string, ArchiveEntry>()
  // The name a GNU `L` or pax `x` header gives the member after it.
  let pending: string | undefined
  for (let m = readMember(archive, 0); m !== undefined; m = readMember(archive, m.next)) {
    if (m.type === 'L') {
      pending = field(m.data, 0, m.data.length)
      continue
    }
    if (m.type === 'x') {
      pending = paxValues(m.data).get('path') ?? pending
      continue
    }
    if (m.type === 'g' || m.type === 'K') continue
    const prefix = field(m.header, 345, 155)
    const name = pending ?? (prefix === '' ? '' : prefix + '/') + field(m.header, 0, 100)
    pending = undefined
    addEntry(entries, memberPath(name), kindOf(m.type, m.header, m.data))
  }
  return entries
}

interface RawMember {
  readonly type: string
  readonly header: Buffer
  readonly data: Buffer
  /** Offset of the header after this member. */
  readonly next: number
}

/** The member whose header starts at `offset`, or undefined at the end-of-archive block. */
function readMember(archive: Buffer, offset: number): RawMember | undefined {
  if (offset + BLOCK > archive.length) return undefined
  const header = archive.subarray(offset, offset + BLOCK)
  if (header.every((byte) => byte === 0)) return undefined
  if (!checksumMatches(header)) {
    throw unreadable(`header at byte ${String(offset)} has a bad checksum`)
  }
  if (header[124] & 0x80) {
    throw unreadable('a member is larger than an octal size field holds')
  }
  const size = octal(header, 124, 12, 'size')
  const dataStart = offset + BLOCK
  if (dataStart + size > archive.length) throw unreadable('the archive ends inside a member')
  return {
    type: String.fromCharCode(header[156]),
    header,
    data: archive.subarray(dataStart, dataStart + size),
    next: dataStart + Math.ceil(size / BLOCK) * BLOCK,
  }
}

function addEntry(entries: Map<string, ArchiveEntry>, path: string, entry: ArchiveEntry): void {
  if (path === '' || isMirrorExcludedPath(path)) return
  const parts = path.split('/')
  for (let depth = 1; depth < parts.length; depth++) {
    const parent = parts.slice(0, depth).join('/')
    if (!entries.has(parent)) entries.set(parent, { kind: 'dir' })
  }
  entries.set(path, entry)
}
