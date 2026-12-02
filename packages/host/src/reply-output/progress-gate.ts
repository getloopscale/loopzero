import type { DisplaySettings } from './display.js'

/**
 * The agent output events a progress gate reads, matched by shape so that `loopzero-presenter`'s
 * `AgentOutputEvent` is assignable as it is without this package depending on it. Every variant the
 * gate does not show is listed by its `type` alone, so a new variant upstream fails to compile at
 * the call site instead of passing through unseen.
 */
export type ProgressEvent =
  | { readonly type: 'reasoning'; readonly text: string }
  | { readonly type: 'tool-call'; readonly name: string; readonly input: unknown }
  | { readonly type: 'status'; readonly status: string; readonly detail?: string }
  | { readonly type: 'text' | 'partial-tool-call' | 'tool-result' | 'error' | 'finish' }

/**
 * The progress lines a platform's display settings let one turn send. With `tool_progress` and
 * `live_status` off and reasoning hidden, `lines` returns nothing and the turn's one reply is all
 * the chat sees. Stateful: build one per turn.
 */
export interface ProgressGate {
  /** The lines to send now for one output event. */
  lines(event: ProgressEvent): string[]
  /** The lines still held back when the stream ends (buffered reasoning). */
  flush(): string[]
}

function preview(input: unknown, length: number): string {
  if (length <= 0) return ''
  // `JSON.stringify` returns undefined for an undefined input or a function, whatever its type says.
  const json = JSON.stringify(input) as string | undefined
  const text = typeof input === 'string' ? input : (json ?? '')
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > length ? `${flat.slice(0, length)}…` : flat
}

/**
 * A progress gate over resolved display settings.
 *
 * - A tool call gets a line when `tool_progress` is `all`, or `new` and the tool differs from the
 *   previous call's; with `live_status: 'full'` the line carries a preview of the input.
 * - A status event gets a line unless `live_status` is `off`; `full` adds its detail.
 * - Reasoning is buffered and sent ahead of the next line, or by `flush`, when `show_reasoning` is on.
 *
 * @param display - The platform's settings, from `resolveDisplay`.
 * @param redactContent - Send only a tool's name and a status word: no tool input preview, no status
 *   detail and no reasoning, since those carry the turn's content (an incognito session). Default false.
 */
export function createProgressGate(display: DisplaySettings, redactContent = false): ProgressGate {
  const shown: DisplaySettings = redactContent
    ? { ...display, show_reasoning: false, tool_preview_length: 0 }
    : display
  let lastTool: string | undefined
  let reasoning = ''
  const reasoningLine = (): string[] => {
    const text = reasoning.trim()
    reasoning = ''
    if (!shown.show_reasoning || text === '') return []
    return [shown.reasoning_style === 'subtext' ? `-# ${text.replace(/\s+/g, ' ')}` : text]
  }
  return {
    lines(event) {
      if (event.type === 'reasoning') {
        if (shown.show_reasoning) reasoning += event.text
        return []
      }
      const out = reasoningLine()
      if (event.type === 'tool-call' && shown.tool_progress !== 'off') {
        if (shown.tool_progress === 'all' || event.name !== lastTool) {
          const detail =
            shown.live_status === 'full' ? preview(event.input, shown.tool_preview_length) : ''
          out.push(detail === '' ? event.name : `${event.name} ${detail}`)
        }
        lastTool = event.name
      } else if (event.type === 'status' && shown.live_status !== 'off') {
        const withDetail = shown.live_status === 'full' && !redactContent && event.detail
        out.push(withDetail ? `${event.status}: ${event.detail}` : event.status)
      }
      return out
    },
    flush: reasoningLine,
  }
}
