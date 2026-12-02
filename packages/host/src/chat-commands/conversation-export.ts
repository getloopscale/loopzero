import type { SessionMessage, SessionMessagePart } from 'loopzero-sdk'

import type { ConversationContext } from './conversation-context.js'
import type { ConversationLabels } from './conversation-text.js'
import { writeWorkspaceExport } from './workspace-export.js'

export { ConversationExportError } from './workspace-export.js'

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
  /**
   * The system prompt and the tools the session's agent was opened with, shown before the
   * messages (`conversationContextOf`). Absent: the page says they are not known.
   */
  readonly context?: ConversationContext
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
.context { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; margin: 0 0 16px; }
.context h2 { font-size: 15px; margin: 0 0 8px; }
.context p { margin: 4px 0; }
details { border-top: 1px dashed var(--line); padding: 6px 0; }
summary { cursor: pointer; font-family: ui-monospace, monospace; }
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

/** Said where the session's system prompt and tools are not known. */
const CONTEXT_UNKNOWN = 'System prompt and tools: not known for this session.'

/** The system prompt and the tools, each tool folded under its name with no script needed. */
function contextSections(
  context: ConversationContext | undefined,
  redact: (text: string) => string,
): string[] {
  if (context === undefined) {
    return [`<section class="context"><p>${escapeHtml(CONTEXT_UNKNOWN)}</p></section>`]
  }
  const prompt =
    context.systemPrompt === undefined
      ? '<p>No system prompt.</p>'
      : `<pre>${escapeHtml(redact(context.systemPrompt))}</pre>`
  const tools = context.tools.map((tool) => {
    const description =
      tool.description === undefined ? '' : `<p>${escapeHtml(redact(tool.description))}</p>`
    const parameters =
      tool.parameters === undefined
        ? ''
        : `<pre>${escapeHtml(redact(JSON.stringify(tool.parameters, null, 2)))}</pre>`
    return `<details><summary>${escapeHtml(tool.name)}</summary>${description}${parameters}</details>`
  })
  const unlisted =
    context.unlistedToolSources === undefined || context.unlistedToolSources.length === 0
      ? ''
      : `<p>Also offered, not listed here: ${escapeHtml(context.unlistedToolSources.join(', '))}</p>`
  return [
    `<section class="context"><h2>System prompt</h2>${prompt}</section>`,
    `<section class="context"><h2>Tools (${String(context.tools.length)})</h2>${tools.join('')}${unlisted}</section>`,
  ]
}

/**
 * A conversation as one self-contained HTML page: one card per message with its speaker, tool
 * calls with their input, tool results with what they returned. Every text is escaped, and the
 * page carries no script, so it shows the same wherever it is opened. A message whose parts are
 * known is drawn from them; otherwise from its text. Before the messages it shows the system
 * prompt and the tools of `context` (each tool folded under its name, with its description and
 * input schema), as OpenClaw's export does; `redact` runs over those too.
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
    ...contextSections(options.context, redact),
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
  /** How long the exported system prompt is and how many tools the page lists; absent without a context. */
  readonly context?: { readonly systemPromptChars: number; readonly tools: number }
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
  const written = await writeWorkspaceExport({
    workspace: options.workspace,
    content: conversationHtml(options.messages, { ...options, exportedAt }),
    format: 'html',
    filePrefix: options.filePrefix ?? 'conversation',
    exportedAt,
    ...(options.path === undefined ? {} : { path: options.path }),
    ...(options.protectedDirs === undefined ? {} : { protectedDirs: options.protectedDirs }),
  })
  const { context } = options
  return {
    ...written,
    messages: options.messages.length,
    ...(context === undefined
      ? {}
      : {
          context: {
            systemPromptChars: context.systemPrompt?.length ?? 0,
            tools: context.tools.length,
          },
        }),
  }
}
