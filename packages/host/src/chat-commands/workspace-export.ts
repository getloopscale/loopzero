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
      | 'not_jsonl'
      | 'not_a_file'
      | 'no_free_name',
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
  jsonl: { extension: '.jsonl', wrongExtension: 'not_jsonl' },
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
