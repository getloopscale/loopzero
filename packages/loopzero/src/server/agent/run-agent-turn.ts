/**
 * One turn of an agent that no request started: a schedule, a queue job or another agent asked for
 * it. The turn lands in the conversation `sessionId` names, the same one `POST /api/agents/<name>`
 * and its approve route continue, so a person can open it later and answer.
 */
import type { WireChunk as UIMessageChunk } from 'loopzero-presenter/wire'

import { makeThreadStartRun } from './build-agent-streamer.js'
import { resolveModelApiKey } from './provider-resolver.js'

export interface AgentTurnInput {
  /** What a file under `agents/` exports: a built agent or a `defineAgentSource`. */
  readonly agent: unknown
  /** The name it is served under. The approve route finds a pending call by it. */
  readonly agentName: string
  readonly sessionId: string
  readonly message: string
  readonly signal?: AbortSignal
}

export type AgentTurnResult =
  | { readonly status: 'done'; readonly text: string }
  /**
   * The agent stopped at a gated call and the approval store holds it. Answering it at
   * `POST /api/agents/<name>/approve/<approvalId>`, or with `answerAgentApproval`, continues the
   * conversation.
   */
  | { readonly status: 'waiting'; readonly text: string; readonly approvalIds: readonly string[] }
  | { readonly status: 'error'; readonly error: string }

/** Only the caller sees this text, so it is the reason itself and not the masked one a page gets. */
export function reasonOf(error: unknown): string {
  // The SDK reports a refused model call as a plain object with a message, not as an Error.
  const message = (error as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' && message !== '' ? message : String(error)
}

const CANCELLED: AgentTurnResult = { status: 'error', error: 'The turn was cancelled.' }

/** Read the turn to its end: what the agent said, what it waits for and why it failed. */
export async function readTurn(stream: AsyncIterable<UIMessageChunk>): Promise<AgentTurnResult> {
  let text = ''
  /** Approval ids by the call each one gates. A call that has a result was answered. */
  const waiting = new Map<string, string>()
  for await (const chunk of stream) {
    switch (chunk.type) {
      case 'text-start':
        text += '\n\n'
        break
      case 'text-delta':
        text += chunk.delta
        break
      case 'tool-approval-request':
        waiting.set(chunk.toolCallId, chunk.approvalId)
        break
      case 'tool-output-available':
      case 'tool-output-error':
        waiting.delete(chunk.toolCallId)
        break
      case 'error':
        return { status: 'error', error: chunk.errorText ?? 'The turn failed.' }
    }
  }
  const said = text.trim()
  return waiting.size > 0
    ? { status: 'waiting', text: said, approvalIds: [...waiting.values()] }
    : { status: 'done', text: said }
}

/**
 * Run one turn and resolve when it ends. A failed turn resolves with `status: 'error'` and its
 * reason; it does not reject.
 *
 * Without `configureApprovalRegistry(createDurableApprovalRegistry(store))` a gated call waits
 * inside this promise until it is answered or its timeout passes. With it the turn ends at once as
 * `waiting`.
 */
export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const { agent, agentName, sessionId, message, signal } = input
  const cancelled = (): boolean => signal?.aborted === true
  if (cancelled()) return CANCELLED
  const start = makeThreadStartRun(agent, resolveModelApiKey, `agent "${agentName}"`, agentName, {
    // No caller, so no trace to join: the spans of this turn open their own.
    request: new Request(`http://localhost/api/agents/${encodeURIComponent(agentName)}`),
    onError: reasonOf,
    ...(signal === undefined ? {} : { signal }),
  })
  let result: AgentTurnResult
  try {
    result = await readTurn(start(sessionId, message))
  } catch (error) {
    result = { status: 'error', error: reasonOf(error) }
  }
  return cancelled() ? CANCELLED : result
}
