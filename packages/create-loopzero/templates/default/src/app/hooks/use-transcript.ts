'use client'

import { useAgent, type UIMessage } from 'loopzero/client'

/**
 * The chat transcript for the view. The framework's client store accumulates the conversation
 * `thread` (committed turns plus the reply being streamed, with stable ids), so this hook is a thin
 * projection: it names the flags the UI reads and nothing else.
 */
export interface ChatTranscript {
  /**
   * The full transcript (committed history plus the reply in flight while streaming).
   *
   * Typed as the framework's `UIMessage`, the shape `useAgent` returns, and NOT as the component
   * library's. Two earlier versions of this template typed it as the renderer's type and a fresh
   * scaffold failed its own `typecheck` (getloopscale/loopzero#80, #396). `app/lib/renderable.ts`
   * converts at the one place that renders.
   */
  thread: UIMessage[]
  isStreaming: boolean
  hasError: boolean
  error: Error | undefined
  /** True while nothing has been said yet. Drives the welcome screen. */
  isEmpty: boolean
  /** Append the user's message and start a new agent turn. */
  sendMessage: (text: string) => void
  /** Stop the reply being streamed. What already arrived stays in the thread. */
  stop: () => void
  /** Tool calls the agent may not run until the person says yes (`.approval(...)` on the agent). */
  pendingApprovals: PendingApproval[]
  /** Answer one of them. The agent continues, or is told no. */
  decide: (approvalId: string, approved: boolean) => void
}

type AgentBinding = ReturnType<typeof useAgent<{ message: string }>>
export type PendingApproval = AgentBinding['pendingApprovals'][number]

/**
 * @param conversationId The conversation to continue. The server keeps history by this id, so a
 * saved conversation that is opened again is one the agent still remembers.
 * @param initialThread The messages of that conversation, to show before the next turn.
 *
 * Both are read once, when the hook mounts: to open a different conversation, remount the
 * component that calls this (the page does it with a `key`).
 */
export function useChatTranscript(
  conversationId: string,
  initialThread: readonly UIMessage[],
): ChatTranscript {
  const { thread, send, status, abort, error, pendingApprovals, approve } = useAgent<{
    message: string
  }>('/api/agents/chat', { chatId: conversationId, initialThread })
  return {
    thread,
    isStreaming: status === 'streaming',
    hasError: status === 'error',
    error,
    isEmpty: thread.length === 0 && status !== 'streaming',
    sendMessage: (text) => send({ message: text }),
    stop: abort,
    pendingApprovals,
    // A failed answer surfaces through `error` like any other failed turn.
    decide: (approvalId, approved) => void approve(approvalId, { approved }),
  }
}
