import type { UIMessage } from 'loopzero/client'

type Part = UIMessage['parts'][number]

const isTool = ({ type }: Part) => type === 'dynamic-tool' || type.startsWith('tool-')
const FINISHED = ['output-available', 'output-error', 'output-denied']

/** The reply without its tool calls and its reasoning, which the stored conversation leaves out too. */
export function spokenOf(message: UIMessage): UIMessage {
  return {
    ...message,
    parts: message.parts.filter((part) => !isTool(part) && part.type !== 'reasoning'),
  }
}

/** What a tool call is, in the owner's words. */
function wordsFor(part: Part): string {
  const name = String(part.toolName ?? part.type.replace(/^tool-/, ''))
  const input = (part.input ?? {}) as Record<string, unknown>
  if (name === 'web_fetch') {
    const url = String(input.url ?? '')
    return URL.canParse(url) ? `Reading ${new URL(url).hostname}` : 'Reading a page'
  }
  if (name === 'remember') return 'Writing it down'
  if (name === 'ask_teammate') {
    return typeof input.name === 'string' ? `Asking ${input.name}` : 'Asking a teammate'
  }
  if (name === 'publish_post') return 'Preparing the post'
  if (name.startsWith('mcp_browser_')) return 'Using the computer'
  return 'Using an app'
}

/** What the bot is doing while a tool runs, or nothing when it is thinking or writing. */
export function doingIn(message: UIMessage | undefined): string | undefined {
  const last = message?.parts.filter(isTool).at(-1)
  if (last === undefined || FINISHED.includes(String(last.state))) return undefined
  return wordsFor(last)
}
