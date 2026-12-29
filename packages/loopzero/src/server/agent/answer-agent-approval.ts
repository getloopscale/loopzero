/**
 * A person's answer to a waiting turn, given somewhere other than the approve route: a chat app, a
 * voice call, a job. The turn goes on as it does after `POST /api/agents/<name>/approve/<id>`, on
 * the same lease, so a crash in the middle of it is recovered the same way.
 */
import type { WireChunk as UIMessageChunk } from 'loopzero-presenter/wire'

import { durableTurnsFor, servedDurableTurns } from './agent-run-recovery.js'
import { getApprovalRegistry } from './approval-registry.js'
import { settleApproval } from './approval-settle.js'
import { makeApprovalResume } from './mount-agent.js'
import { resolveModelApiKey } from './provider-resolver.js'
import { readTurn, reasonOf, type AgentTurnResult } from './run-agent-turn.js'

export interface AgentApprovalAnswer {
  /** What a file under `agents/` exports: a built agent or a `defineAgentSource`. */
  readonly agent: unknown
  /** The name it is served under. */
  readonly agentName: string
  readonly approvalId: string
  readonly approved: boolean
  /** What the agent is told with the answer. */
  readonly reason?: string
}

/** The chunks of a turn streamed as server-sent events. */
async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<UIMessageChunk> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const bytes of body) {
    const lines = (rest + decoder.decode(bytes, { stream: true })).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      if (line.startsWith('data: {')) yield JSON.parse(line.slice(6)) as UIMessageChunk
    }
  }
}

/**
 * Answer the pending approval `approvalId` and resolve when the turn that goes on ends. Resolves
 * `not_pending` when the id is unknown or was answered already, and `waiting` when the turn needs
 * another answer. Like `runAgentTurn`, it does not reject when the turn fails.
 *
 * Whoever calls it has checked that this person may answer: no policy is read here. It needs
 * `configureApprovalRegistry(createDurableApprovalRegistry(store))`, the store where a turn waits.
 */
export async function answerAgentApproval(
  input: AgentApprovalAnswer,
): Promise<AgentTurnResult | { readonly status: 'not_pending' }> {
  const { agent, agentName, approvalId, approved, reason } = input
  const { store } = getApprovalRegistry()
  if (store === undefined) {
    throw new Error(
      'answerAgentApproval needs an approval store: call configureApprovalRegistry(createDurableApprovalRegistry(store)) at startup.',
    )
  }
  const served = servedDurableTurns()
  const resume = makeApprovalResume(
    { default: agent },
    new Request(`http://localhost/api/agents/${encodeURIComponent(agentName)}`, { method: 'POST' }),
    resolveModelApiKey,
    {
      source: `agent "${agentName}"`,
      agentName,
      csrfMode: 'off',
      // The caller admitted this person. The module's own policy guards its routes.
      policy: 'public',
      ...(served === undefined ? {} : { projectRoot: served.projectRoot }),
      ...durableTurnsFor(served?.turns, agentName),
    },
  )
  try {
    const outcome = await settleApproval(
      store,
      approvalId,
      { approved, ...(reason === undefined ? {} : { reason }) },
      resume,
      { agentName },
    )
    if (outcome.status === 'not_pending') return { status: 'not_pending' }
    if (outcome.status === 'waiting') {
      return { status: 'waiting', text: '', approvalIds: outcome.pending }
    }
    const { ok, body, status } = outcome.result
    if (ok && body !== null) return await readTurn(chunksOf(body))
    const refusal = (await outcome.result.json().catch(() => ({}))) as {
      error?: { message?: string }
    }
    return { status: 'error', error: refusal.error?.message ?? `HTTP ${String(status)}` }
  } catch (error) {
    return { status: 'error', error: reasonOf(error) }
  }
}
