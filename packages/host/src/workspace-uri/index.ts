import { constants as fsConstants } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

import { HostError } from '../host-error.js'

/** The scheme of a workspace file address: `lzero://<root>/<path>[#<fragment>]`. */
export const WORKSPACE_URI_SCHEME = 'lzero'

/** Why a workspace address was refused. Stable and machine-readable. */
export type WorkspaceUriErrorCode =
  | 'malformed'
  | 'traversal'
  | 'unknown_root'
  | 'symlink_escape'
  | 'not_found'
  | 'not_a_file'
  | 'not_a_directory'
  | 'too_large'

/** A refused workspace address. The message names the address, never a file's content. */
export class WorkspaceUriError extends HostError {
  declare readonly code: WorkspaceUriErrorCode

  constructor(code: WorkspaceUriErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'WorkspaceUriError'
  }
}

/** What a stat or a directory entry is, as an address resolves it. */
function kindOf(info: {
  isFile: () => boolean
  isDirectory: () => boolean
}): 'file' | 'directory' | 'other' {
  if (info.isFile()) return 'file'
  if (info.isDirectory()) return 'directory'
  return 'other'
}

/** A parsed address. `segments` is the path below the root, decoded; empty for the root itself. */
export interface WorkspaceUri {
  readonly root: string
  readonly segments: readonly string[]
  /** The part after `#`, decoded; what it means is the caller's (a section, a JSON leaf). */
  readonly fragment: string | undefined
}

/** The directory each root name stands for, or `undefined` for a name that has none. */
export type WorkspaceRoots =
  | Readonly<Record<string, string>>
  | ((name: string) => string | undefined)

/** An address resolved to a real path inside its root. */
export interface ResolvedWorkspaceUri {
  readonly uri: WorkspaceUri
  /** The root directory with every symlink resolved. */
  readonly rootPath: string
  /** The target with every symlink resolved; always inside `rootPath`. */
  readonly path: string
  /** `path` relative to `rootPath`, with `/` separators; `''` for the root. */
  readonly relativePath: string
  readonly kind: 'file' | 'directory' | 'other'
}

export interface WorkspaceListEntry {
  readonly name: string
  readonly kind: 'file' | 'directory' | 'symlink' | 'other'
  /** The entry's own address. */
  readonly uri: string
}

const MAX_URI_BYTES = 4096
const MAX_SEGMENTS = 64
const ROOT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
const CONTROL = /[\u0000-\u001f\u007f]/
const DEFAULT_MAX_READ_BYTES = 16 * 1024 * 1024

const malformed = (text: string, why: string): never => {
  throw new WorkspaceUriError(
    'malformed',
    `${JSON.stringify(text.slice(0, 200))} is not a workspace address: ${why}`,
  )
}

function decode(part: string, text: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return malformed(text, 'it holds a broken percent-escape')
  }
}

/**
 * Parse `lzero://<root>/<path>[#<fragment>]`. The path is percent-decoded segment by segment and
 * may be empty (the root itself). Refused, before any file is touched: another scheme, a query, a
 * control character, an empty segment, a backslash, an encoded `/`, and any `.` or `..` segment
 * (`traversal`).
 */
export function parseWorkspaceUri(text: string): WorkspaceUri {
  if (typeof text !== 'string') return malformed(String(text), 'it is not a string')
  if (Buffer.byteLength(text, 'utf8') > MAX_URI_BYTES)
    malformed(text, `it is longer than ${MAX_URI_BYTES} bytes`)
  const prefix = `${WORKSPACE_URI_SCHEME}://`
  if (!text.startsWith(prefix)) malformed(text, `it does not start with ${prefix}`)
  if (CONTROL.test(text)) malformed(text, 'it holds a control character')
  const hash = text.indexOf('#')
  const body = hash < 0 ? text.slice(prefix.length) : text.slice(prefix.length, hash)
  const fragmentText = hash < 0 ? undefined : text.slice(hash + 1)
  if (body.includes('?')) malformed(text, 'a query (?) is not part of a workspace address')
  if (body.includes('\\')) malformed(text, 'a backslash is not a path separator here')
  const [root = '', ...rawSegments] = body.split('/')
  if (!ROOT_NAME.test(root))
    malformed(text, 'the root must be 1 to 64 letters, digits, ".", "_" or "-"')
  // `lzero://main` and `lzero://main/` both name the root.
  const parts =
    rawSegments.length > 0 && rawSegments.at(-1) === '' ? rawSegments.slice(0, -1) : rawSegments
  if (parts.length > MAX_SEGMENTS) malformed(text, `it has more than ${MAX_SEGMENTS} path segments`)
  const segments = parts.map((part) => {
    if (part === '') malformed(text, 'it holds an empty path segment (//)')
    const segment = decode(part, text)
    if (segment.includes('/') || segment.includes('\\') || segment.includes('\0'))
      malformed(text, 'a segment encodes a path separator')
    if (CONTROL.test(segment)) malformed(text, 'a segment encodes a control character')
    if (segment === '.' || segment === '..')
      throw new WorkspaceUriError(
        'traversal',
        `${JSON.stringify(text.slice(0, 200))} leaves its root: "${segment}" segments are refused`,
      )
    return segment
  })
  const fragment =
    fragmentText === undefined || fragmentText === '' ? undefined : decode(fragmentText, text)
  return { root, segments, fragment }
}

/** The text of `uri`; `parseWorkspaceUri(formatWorkspaceUri(uri))` gives `uri` back. */
export function formatWorkspaceUri(uri: WorkspaceUri): string {
  const path = uri.segments.map((segment) => encodeURIComponent(segment)).join('/')
  const fragment =
    uri.fragment === undefined ? '' : `#${encodeURIComponent(uri.fragment).replace(/%2F/g, '/')}`
  return `${WORKSPACE_URI_SCHEME}://${uri.root}/${path}${fragment}`
}

function rootDirectory(roots: WorkspaceRoots, name: string): string | undefined {
  if (typeof roots === 'function') return roots(name)
  return Object.hasOwn(roots, name) ? roots[name] : undefined
}

function inside(rootPath: string, target: string): string | undefined {
  const rel = relative(rootPath, target)
  if (rel === '') return ''
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined
  return rel.split(sep).join('/')
}

/**
 * Resolve `uri` against `roots` to a real path. Every symlink on the way is followed and the result
 * must stay inside the root's own real path; a link that leads out is `symlink_escape`. A missing
 * target is `not_found`, an unknown root `unknown_root`.
 */
export async function resolveWorkspaceUri(
  uri: WorkspaceUri | string,
  roots: WorkspaceRoots,
): Promise<ResolvedWorkspaceUri> {
  const parsed = typeof uri === 'string' ? parseWorkspaceUri(uri) : uri
  const shown = formatWorkspaceUri(parsed)
  const directory = rootDirectory(roots, parsed.root)
  if (directory === undefined || directory === '')
    throw new WorkspaceUriError(
      'unknown_root',
      `${shown}: no workspace root is named "${parsed.root}"`,
    )
  let rootPath: string
  try {
    rootPath = await realpath(directory)
  } catch (error) {
    throw new WorkspaceUriError(
      'unknown_root',
      `${shown}: the root "${parsed.root}" is not a directory that exists`,
      { cause: error },
    )
  }
  let path: string
  try {
    path = await realpath(join(rootPath, ...parsed.segments))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new WorkspaceUriError(
        'not_found',
        `${shown}: no such file or directory in the root "${parsed.root}"`,
        { cause: error },
      )
    throw error
  }
  const relativePath = inside(rootPath, path)
  if (relativePath === undefined)
    throw new WorkspaceUriError(
      'symlink_escape',
      `${shown}: a symbolic link leads outside the root "${parsed.root}"`,
    )
  const info = await stat(path)
  return { uri: parsed, rootPath, path, relativePath, kind: kindOf(info) }
}

/**
 * The bytes of the file `uri` names, at most `maxBytes` (default 16 MiB). The resolved path is
 * opened without following a final symlink and without blocking on a FIFO, so a link swapped in
 * after resolution is refused rather than read.
 */
export async function readWorkspaceFile(
  uri: WorkspaceUri | string,
  roots: WorkspaceRoots,
  options: { readonly maxBytes?: number } = {},
): Promise<{ readonly resolved: ResolvedWorkspaceUri; readonly bytes: Buffer }> {
  const resolved = await resolveWorkspaceUri(uri, roots)
  const shown = formatWorkspaceUri(resolved.uri)
  if (resolved.kind !== 'file')
    throw new WorkspaceUriError('not_a_file', `${shown}: is a ${resolved.kind}, not a file`)
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_READ_BYTES
  let handle
  try {
    handle = await open(
      resolved.path,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP')
      throw new WorkspaceUriError(
        'symlink_escape',
        `${shown}: the file was replaced by a symbolic link`,
        { cause: error },
      )
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new WorkspaceUriError('not_a_file', `${shown}: is not a regular file`)
    if (info.size > maxBytes)
      throw new WorkspaceUriError(
        'too_large',
        `${shown}: is ${info.size} bytes, more than the ${maxBytes} allowed`,
      )
    const bytes = await handle.readFile()
    if (bytes.length > maxBytes)
      throw new WorkspaceUriError(
        'too_large',
        `${shown}: grew past the ${maxBytes} bytes allowed while it was read`,
      )
    return { resolved, bytes }
  } finally {
    await handle.close()
  }
}

/** The entries of the directory `uri` names, sorted by name, each with its own address. */
export async function listWorkspaceDirectory(
  uri: WorkspaceUri | string,
  roots: WorkspaceRoots,
): Promise<{
  readonly resolved: ResolvedWorkspaceUri
  readonly entries: readonly WorkspaceListEntry[]
}> {
  const resolved = await resolveWorkspaceUri(uri, roots)
  const shown = formatWorkspaceUri(resolved.uri)
  if (resolved.kind !== 'directory')
    throw new WorkspaceUriError(
      'not_a_directory',
      `${shown}: is a ${resolved.kind}, not a directory`,
    )
  // Addresses are built from the path the caller gave, so a listing never reveals the root's real path.
  const dirents = await readdir(resolved.path, { withFileTypes: true })
  const entries = dirents
    .map((dirent) => ({
      name: dirent.name,
      kind: dirent.isSymbolicLink() ? ('symlink' as const) : kindOf(dirent),
      uri: formatWorkspaceUri({
        root: resolved.uri.root,
        segments: [...resolved.uri.segments, dirent.name],
        fragment: undefined,
      }),
    }))
    // By code unit, not locale, so the order is the same on every machine.
    .sort((a, b) => Number(a.name > b.name) - Number(a.name < b.name))
  return { resolved, entries }
}
