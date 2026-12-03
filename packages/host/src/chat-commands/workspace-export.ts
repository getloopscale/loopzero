import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { HostError } from '../host-error.js'

/** Why a conversation export refused the path it was given, or could not find a free name. */
export class ConversationExportError extends HostError {
  constructor(
    code:
      | 'outside_workspace'
      | 'protected_path'
      | 'not_html'
      | 'not_a_file'
      | 'no_free_name'
      | 'not_relative'
      | 'folder_exists',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'ConversationExportError'
  }
}

/** The kinds of file an export writes, with the refusal of a path that is not one. */
export const EXPORT_FORMATS = {
  html: { extension: '.html', wrongExtension: 'not_html' },
} as const

export interface WorkspaceExportOptions {
  /** The folder the export is written in; a given path must stay inside it. */
  readonly workspace: string
  readonly content: string
  readonly format: keyof typeof EXPORT_FORMATS
  /** Relative to the workspace or absolute inside it; absent: a new file named for `exportedAt`. */
  readonly path?: string
  /** The start of a generated file name. */
  readonly filePrefix: string
  /** Folders of the workspace (relative) no export may be written in. */
  readonly protectedDirs?: readonly string[]
  readonly exportedAt: Date
}

/** Where an export was written. */
export interface WorkspaceExportFile {
  /** The absolute path of the file. */
  readonly file: string
  /** The path of the file relative to the workspace. */
  readonly relativePath: string
}

/** How many numbered names a generated export tries before it gives up. */
const MAX_NAME_ATTEMPTS = 100

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)
}

const errnoOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code

/** The deepest folder of `path` that exists, `path` itself when it does. */
async function deepestExisting(path: string): Promise<string> {
  let current = path
  for (;;) {
    try {
      await lstat(current)
      return current
    } catch (error) {
      if (errnoOf(error) !== 'ENOENT') throw error
      const parent = dirname(current)
      if (parent === current) return current
      current = parent
    }
  }
}

/** Make the folders of `target` inside `root`, refusing any that resolves outside it. */
async function ensureFolder(root: string, target: string, shown: string): Promise<void> {
  const folder = dirname(target)
  const existing = await deepestExisting(folder)
  const real = await realpath(existing)
  if (real !== root && !isInside(root, real)) {
    throw new ConversationExportError(
      'outside_workspace',
      `${shown} leads outside the workspace through a symbolic link`,
    )
  }
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 })
  } catch (error) {
    if (errnoOf(error) === 'ENOTDIR' || errnoOf(error) === 'EEXIST') {
      throw new ConversationExportError('not_a_file', `${shown}: a part of its folder is a file`, {
        cause: error,
      })
    }
    throw error
  }
}

/** Write `content` to `file`, never through a symbolic link; `exclusive` refuses a file already there. */
async function writeFile(
  file: string,
  content: string,
  exclusive: boolean,
  shown: string,
): Promise<boolean> {
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_NOFOLLOW |
    (exclusive ? constants.O_EXCL : constants.O_TRUNC)
  let handle
  try {
    handle = await open(file, flags, 0o600)
  } catch (error) {
    const code = errnoOf(error)
    if (exclusive && code === 'EEXIST') return false
    if (code === 'ELOOP' || code === 'EISDIR' || code === 'ENOTDIR') {
      throw new ConversationExportError(
        'not_a_file',
        `${shown} is not a regular file the export can replace (${code})`,
        { cause: error },
      )
    }
    throw error
  }
  try {
    await handle.chmod(0o600)
    await handle.writeFile(content, 'utf8')
  } finally {
    await handle.close()
  }
  return true
}

/**
 * Write an export inside `workspace`. With no `path`, a new file named
 * `<filePrefix>-<time><extension>` is made, numbered `-2`, `-3`, ... rather than replacing an
 * earlier export. A given `path` must end in the format's extension, stay inside the workspace
 * (also through symbolic links) and keep out of `protectedDirs`; its folders are made, and a
 * regular file there is replaced. Every refusal is a {@link ConversationExportError}. Files are
 * written mode 0600.
 */
export async function writeWorkspaceExport(
  options: WorkspaceExportOptions,
): Promise<WorkspaceExportFile> {
  const { extension, wrongExtension } = EXPORT_FORMATS[options.format]
  const root = await realpath(options.workspace)
  const done = (file: string): WorkspaceExportFile => ({ file, relativePath: relative(root, file) })

  if (options.path === undefined) {
    const stamp = options.exportedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const base = `${options.filePrefix}-${stamp}`
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
      const name = attempt === 1 ? `${base}${extension}` : `${base}-${String(attempt)}${extension}`
      const file = join(root, name)
      if (await writeFile(file, options.content, true, file)) return done(file)
    }
    throw new ConversationExportError(
      'no_free_name',
      `no free export name near ${base}${extension} after ${String(MAX_NAME_ATTEMPTS)} tries`,
    )
  }

  const shown = options.path
  const given = resolve(options.workspace, options.path)
  // An absolute path written under the workspace as configured is read under its real location.
  const lexicalRoot = resolve(options.workspace)
  const target = isInside(lexicalRoot, given) ? join(root, relative(lexicalRoot, given)) : given
  if (!isInside(root, target)) {
    throw new ConversationExportError('outside_workspace', `${shown} is not inside the workspace`)
  }
  if (!target.toLowerCase().endsWith(extension)) {
    throw new ConversationExportError(wrongExtension, `${shown} does not end in ${extension}`)
  }
  const rel = relative(root, target)
  const guarded = (options.protectedDirs ?? []).find(
    (dir) => rel === dir || rel.startsWith(`${dir}${sep}`),
  )
  if (guarded !== undefined) {
    throw new ConversationExportError(
      'protected_path',
      `${shown} is inside ${guarded}, which holds the app's own state`,
    )
  }
  await ensureFolder(root, target, shown)
  await writeFile(target, options.content, false, shown)
  return done(target)
}

/** One file of a folder export: its name inside the folder and what it holds. */
export interface WorkspaceExportEntry {
  readonly name: string
  readonly content: string
}

export interface WorkspaceFolderExportOptions {
  /** The folder the export is written in; the export's own folder is made inside it. */
  readonly workspace: string
  /** The files, written in this order. Names are plain file names, never paths. */
  readonly files: readonly WorkspaceExportEntry[]
  /**
   * The export's folder, relative to the workspace. An absolute path, a `~` path, one that climbs
   * out with `..`, and a folder that already exists are refused. Absent: a new folder
   * `<parent>/<name>-<time>` is made.
   */
  readonly folder?: string
  /** Where a generated folder goes, relative to the workspace. */
  readonly parent: string
  /** The start of a generated folder's name. */
  readonly name: string
  /** Folders of the workspace (relative) no export may be written in. */
  readonly protectedDirs?: readonly string[]
  readonly exportedAt: Date
}

/** Where a folder export was written. */
export interface WorkspaceFolderExport {
  /** The absolute path of the folder. */
  readonly folder: string
  /** The path of the folder relative to the workspace. */
  readonly relativePath: string
}

/** Make `folder` and no other: `false` when it is already there. */
async function makeNewFolder(folder: string, shown: string): Promise<boolean> {
  try {
    await mkdir(folder, { mode: 0o700 })
    return true
  } catch (error) {
    const code = errnoOf(error)
    if (code === 'EEXIST') return false
    if (code === 'ENOTDIR') {
      throw new ConversationExportError('not_a_file', `${shown}: a part of its folder is a file`, {
        cause: error,
      })
    }
    throw error
  }
}

/**
 * Write an export made of several files into a new folder inside `workspace`, the way OpenClaw
 * hands a trajectory over. The folder is always new: with no `folder`, `<parent>/<name>-<time>` is
 * made, numbered `-2`, `-3`, ... rather than reusing an earlier export; a given `folder` must be a
 * relative path that stays inside the workspace (also through symbolic links), keeps out of
 * `protectedDirs`, and does not exist yet. Each file is written mode 0600, never through a symbolic
 * link. Every refusal is a {@link ConversationExportError}.
 */
export async function writeWorkspaceFolder(
  options: WorkspaceFolderExportOptions,
): Promise<WorkspaceFolderExport> {
  const root = await realpath(options.workspace)
  const given = options.folder?.trim()
  if (given !== undefined && (isAbsolute(given) || given.startsWith('~'))) {
    throw new ConversationExportError(
      'not_relative',
      `${given} is not a folder name relative to the workspace`,
    )
  }
  const stamp = options.exportedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const base = given ?? join(options.parent, `${options.name}-${stamp}`)
  const shown = base
  const first = resolve(root, base)
  if (!isInside(root, first)) {
    throw new ConversationExportError('outside_workspace', `${shown} is not inside the workspace`)
  }
  const rel = relative(root, first)
  const guarded = (options.protectedDirs ?? []).find(
    (dir) => rel === dir || rel.startsWith(`${dir}${sep}`),
  )
  if (guarded !== undefined) {
    throw new ConversationExportError(
      'protected_path',
      `${shown} is inside ${guarded}, which holds the app's own state`,
    )
  }
  // The folder's parent is made (and checked against symbolic links) the way a file's folder is.
  await ensureFolder(root, first, shown)
  let folder: string | undefined
  const attempts = given === undefined ? MAX_NAME_ATTEMPTS : 1
  for (let attempt = 1; attempt <= attempts && folder === undefined; attempt += 1) {
    const candidate = attempt === 1 ? first : `${first}-${String(attempt)}`
    if (await makeNewFolder(candidate, shown)) folder = candidate
  }
  if (folder === undefined) {
    if (given !== undefined) {
      throw new ConversationExportError(
        'folder_exists',
        `${shown} already exists; name a new folder so no earlier export is overwritten`,
      )
    }
    throw new ConversationExportError(
      'no_free_name',
      `no free export folder near ${shown} after ${String(MAX_NAME_ATTEMPTS)} tries`,
    )
  }
  for (const entry of options.files) {
    const file = join(folder, entry.name)
    if (!(await writeFile(file, entry.content, true, join(shown, entry.name)))) {
      throw new ConversationExportError(
        'folder_exists',
        `${join(shown, entry.name)} appeared while the export was being written`,
      )
    }
  }
  return { folder, relativePath: relative(root, folder) }
}
