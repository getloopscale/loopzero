import type { SharedSession } from './share-store.js'
import type { SnapshotToolCall } from './snapshot.js'

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/** The page's only style; the policy admits it by this exact text and nothing else. */
export const TRANSCRIPT_CSS = `
:root{color-scheme:light dark;--bg:#fafafa;--card:#fff;--text:#1c1c1c;--muted:#666;--border:#e2e2e2;--accent:#3b5bdb}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--card:#1d1d1d;--text:#ececec;--muted:#9a9a9a;--border:#333;--accent:#91a7ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 48px}h1{font-size:1.4rem;margin:0 0 4px}
.meta{color:var(--muted);font-size:.85rem;margin:0 0 24px}
.message{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:0 0 12px}
.role{font-size:.75rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 6px}
.message.user .role{color:var(--accent)}.text{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
details{margin-top:8px;font-size:.85rem}summary{cursor:pointer;color:var(--muted)}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:8px;margin:6px 0 0}
.notice{color:var(--muted);font-size:.85rem;border-top:1px solid var(--border);padding-top:12px}
`

function toolCallHtml(call: SnapshotToolCall): string {
  const name = escapeHtml(call.name)
  if (call.output === undefined) return `<li>${name}</li>`
  const failed = call.isError === true ? ' (failed)' : ''
  return `<li>${name}${failed}<pre>${escapeHtml(call.output)}</pre></li>`
}

function toolCallsHtml(session: SharedSession, index: number): string {
  const calls = session.snapshot.messages[index]?.toolCalls ?? []
  if (calls.length === 0) return ''
  const items = calls.map((call) => toolCallHtml(call)).join('')
  return `<details><summary>${String(calls.length)} tool call${calls.length === 1 ? '' : 's'}</summary><ul>${items}</ul></details>`
}

/**
 * A shared session as one read-only HTML page: no script, every text escaped, so a transcript can
 * show markup without running it.
 */
export function transcriptPageHtml(
  session: SharedSession,
  labels: { readonly assistant: string },
): string {
  const { snapshot } = session
  const messages = snapshot.messages
    .map((message, index) => {
      const role = message.role === 'user' ? 'Person' : labels.assistant
      const text = message.text === '' ? '' : `<p class="text">${escapeHtml(message.text)}</p>`
      return `<article class="message ${message.role}"><p class="role">${escapeHtml(role)}</p>${text}${toolCallsHtml(session, index)}</article>`
    })
    .join('\n')
  const notes = [
    `Shared from ${escapeHtml(snapshot.source)}`,
    `updated ${escapeHtml(snapshot.updatedAt)}`,
    `link expires ${escapeHtml(session.expiresAt)}`,
  ]
  const truncated = snapshot.truncated
    ? '<p class="notice">Some messages were left out or shortened to fit.</p>'
    : ''
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(snapshot.title)}</title><style>${TRANSCRIPT_CSS}</style></head>
<body><main><h1>${escapeHtml(snapshot.title)}</h1><p class="meta">${notes.join(' · ')}</p>
${messages}
${truncated}<p class="notice">A read-only copy. Secrets this app knew of were masked; read it before passing it on.</p></main></body></html>`
}
