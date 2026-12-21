/**
 * A continuation turn that `loopzero-sdk` refuses at the send (getloopscale/loopzero#172).
 *
 * The SDK checks a resume before it writes anything: every deferred call needs a decision, and the
 * data a paused call is resumed with must fit its tool's `resumeSchema`, also inside a paused
 * subagent. A refused send arrives as the first frames of the stream, after the route has taken the
 * approval records. Read that far before answering, so the route can answer 400 with the SDK's
 * reason and put the records back, instead of a 200 that consumed them.
 */
import { WIRE_ERROR_CODE_PART, type WireChunk } from 'loopzero-presenter/wire'

/** The SDK's codes for a resume it refuses before the turn starts. */
const SEND_REFUSALS: ReadonlySet<string> = new Set([
  'no_deferred_tool_calls',
  'tool_decision_duplicate',
  'tool_decision_invalid',
  'tool_decision_missing',
  'tool_decision_unknown',
  'tool_decision_unsupported',
  'tool_resume_data_invalid',
  // A recovery the SDK refuses (`SendOptions.recoverInterruptedTurn`): another process took the
  // turn over or finished it, the turn waits for decisions, or this process is shutting down.
  'agent_run_not_interrupted',
  'agent_run_deferred',
  'agent_run_in_progress',
  'agent_runs_draining',
  // Another process holds the session's writer: it is answering or continuing the same turn.
  'session_busy',
])

export type PeekedResume =
  | { readonly refusal: Response }
  | { readonly stream: AsyncGenerator<WireChunk> }

function errorCodeOf(chunk: WireChunk): string | undefined {
  if (chunk.type !== WIRE_ERROR_CODE_PART) return undefined
  const code = (chunk as { data?: { code?: unknown } }).data?.code
  return typeof code === 'string' ? code : undefined
}

async function* replay(
  head: readonly WireChunk[],
  rest: AsyncGenerator<WireChunk>,
): AsyncGenerator<WireChunk> {
  yield* head
  yield* rest
}

/**
 * Reads `stream` up to its first frame after `start`. A refusal of the send becomes a 400 whose
 * `error.code` is the SDK's code in upper case; anything else is the same stream, from the start.
 */
export async function peekResumeRefusal(stream: AsyncGenerator<WireChunk>): Promise<PeekedResume> {
  const head: WireChunk[] = []
  for (;;) {
    const next = await stream.next()
    if (next.done === true) return { stream: replay(head, stream) }
    head.push(next.value)
    if (next.value.type === 'start') continue
    const code = errorCodeOf(next.value)
    if (code === undefined || !SEND_REFUSALS.has(code)) return { stream: replay(head, stream) }
    const error = await stream.next()
    await stream.return(undefined)
    const message =
      error.done !== true && error.value.type === 'error'
        ? (error.value as { errorText: string }).errorText
        : `The turn could not be resumed: ${code}`
    const refusal = new Response(JSON.stringify({ error: { code: code.toUpperCase(), message } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
    return { refusal }
  }
}
