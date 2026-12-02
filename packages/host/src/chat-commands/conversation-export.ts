import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import type { SessionMessage, SessionMessagePart } from 'loopzero-sdk'

import { HostError } from '../host-error.js'

import type { ConversationLabels } from './conversation-text.js'

/** Why a conversation export refused the path it was given, or could not find a free name. */
export class ConversationExportError extends HostError {
  constructor(
    code: 'outside_workspace' | 'protected_path' | 'not_html' | 'not_a_file' | 'no_free_name',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'ConversationExportError'
  }
}

export interface ConversationHtmlOptions {
  /** The page's title and heading. */
  readonly title: string
  /** When the export was made, shown under the heading. */
  readonly exportedAt: Date
  readonly labels?: ConversationLabels
  /**
   * Applied to every text the page shows (message text, tool input, tool result) before it is
   * escaped, such as masking the values no export may carry. Default: none.
   */
  readonly redact?: (text: string) => string
}

const DEFAULT_LABELS: ConversationLabels = { user: 'You', assistant: 'Assistant' }

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const STYLE = `
:root { color-scheme: light dark; --bg: #fafafa; --fg: #1d1d1f; --card: #fff; --line: #d9d9de; --muted: #6e6e73; --user: #eef3ff; }
@media (prefers-color-scheme: dark) { :root { --bg: #141416; --fg: #ececf0; --card: #1e1e22; --line: #34343a; --muted: #9a9aa2; --user: #1f2a44; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
header p { color: var(--muted); margin: 4px 0 24px; }
.message { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; margin: 0 0 12px; }
.message.user { background: var(--user); }
.speaker { font-weight: 600; margin: 0 0 6px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.tool { border-top: 1px dashed var(--line); margin-top: 8px; padding-top: 8px; }
.tool h3 { font-size: 13px; color: var(--muted); margin: 0 0 4px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.45 ui-monospace, monospace; margin: 0; }
`

/** The text of a tool result as a page shows it: its text blocks, and a marker for any other kind. */
function resultText(
  content: Extract<SessionMessagePart, { type: 'tool_result' }>['content'],
): string {
  if (typeof content === 'string') return content
  return content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n')
}

function messageBody(message: SessionMessage, redact: (text: string) => string): string {
  const parts: readonly SessionMessagePart[] = message.parts ?? [
    { type: 'text', text: message.text },
  ]
  return parts
    .map((part) => {
      switch (part.type) {
        case 'text':
          return part.text.trim() === ''
            ? ''
            : `<p class="text">${escapeHtml(redact(part.text.trim()))}</p>`
        case 'tool_use':
          return `<div class="tool"><h3>Tool call: ${escapeHtml(part.name)}</h3><pre>${escapeHtml(redact(JSON.stringify(part.input, null, 2)))}</pre></div>`
        case 'tool_result':
          return `<div class="tool"><h3>Tool result${part.isError === true ? ' (error)' : ''}</h3><pre>${escapeHtml(redact(resultText(part.content)))}</pre></div>`
      }
    })
    .join('')
}

/**
 * A conversation as one self-contained HTML page: one card per message with its speaker, tool
 * calls with their input, tool results with what they returned. Every text is escaped, and the
 * page carries no script, so it shows the same wherever it is opened. A message whose parts are
 * known is drawn from them; otherwise from its text.
 */
export function conversationHtml(
  messages: readonly SessionMessage[],
  options: ConversationHtmlOptions,
): string {
  const labels = options.labels ?? DEFAULT_LABELS
  const redact = options.redact ?? ((text: string) => text)
  const cards = messages
    .map((message) => {
      const body = messageBody(message, redact)
      if (body === '') return ''
      // A tool's results travel as a user turn, but no person wrote them.
      const toolOnly =
        message.parts !== undefined &&
        message.parts.length > 0 &&
        message.parts.every((part) => part.type === 'tool_result')
      const person = message.role === 'user' ? labels.user : labels.assistant
      const speaker = toolOnly ? 'Tools' : person
      return `<section class="message ${message.role}"><p class="speaker">${escapeHtml(speaker)}</p>${body}</section>`
    })
    .filter((card) => card !== '')
  const count = `${String(messages.length)} ${messages.length === 1 ? 'message' : 'messages'}`
  const title = escapeHtml(options.title)
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body><main>',
    `<header><h1>${title}</h1><p>Exported ${escapeHtml(options.exportedAt.toISOString())}, ${count}</p></header>`,
    ...cards,
    '</main></body>',
    '</html>',
    '',
  ].join('\n')
}

export interface ExportConversationOptions extends Omit<ConversationHtmlOptions, 'exportedAt'> {
  /** The folder the export is written in; a given path must stay inside it. */
  readonly workspace: string
  readonly messages: readonly SessionMessage[]
  /**
   * Where to write, relative to the workspace or absolute inside it; must end in `.html`. A file
   * already there is replaced. Absent: a new file in the workspace named for the export's time.
   */
  readonly path?: string
  /** The start of a generated file name. Default: `conversation`. */
  readonly filePrefix?: string
  /** Folders of the workspace (relative) no export may be written in, such as an app's state. */
  readonly protectedDirs?: readonly string[]
  /** Default: now. */
  readonly exportedAt?: Date
}

/** Where an export was written, and how many messages it holds. */
export interface ExportedConversation {
  /** The absolute path of the file. */
  readonly file: string
  /** The path of the file relative to the workspace. */
  readonly relativePath: string
  readonly messages: number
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

/** Write `html` to `file`, never through a symbolic link; `exclusive` refuses a file already there. */
async function writeFile(
  file: string,
  html: string,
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
    await handle.writeFile(html, 'utf8')
  } finally {
    await handle.close()
  }
  return true
}

/**
 * Write a conversation as an HTML page ({@link conversationHtml}) inside `workspace`, the way an
 * assistant's `/export` hands a conversation over. With no `path`, a new file named
 * `<filePrefix>-<time>.html` is made, numbered `-2`, `-3`, ... rather than replacing an earlier
 * export. A given `path` must end in `.html`, stay inside the workspace (also through symbolic
 * links) and keep out of `protectedDirs`; its folders are made, and a regular file there is
 * replaced. Every refusal is a {@link ConversationExportError}. Files are written mode 0600.
 */
export async function exportConversationHtml(
  options: ExportConversationOptions,
): Promise<ExportedConversation> {
  const exportedAt = options.exportedAt ?? new Date()
  const root = await realpath(options.workspace)
  const html = conversationHtml(options.messages, { ...options, exportedAt })
  const done = (file: string): ExportedConversation => ({
    file,
    relativePath: relative(root, file),
    messages: options.messages.length,
  })

  if (options.path === undefined) {
    const stamp = exportedAt.toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const base = `${options.filePrefix ?? 'conversation'}-${stamp}`
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
      const file = join(root, attempt === 1 ? `${base}.html` : `${base}-${String(attempt)}.html`)
      if (await writeFile(file, html, true, file)) return done(file)
    }
    throw new ConversationExportError(
      'no_free_name',
      `no free export name near ${base}.html after ${String(MAX_NAME_ATTEMPTS)} tries`,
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
  if (!target.toLowerCase().endsWith('.html')) {
    throw new ConversationExportError('not_html', `${shown} does not end in .html`)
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
  await writeFile(target, html, false, shown)
  return done(target)
}
