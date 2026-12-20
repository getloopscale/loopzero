/** The part of a conversation message this reads; every surface's `useAgent` thread has it. */
export interface ReportedReply {
  readonly role: string
  readonly metadata?: unknown
}

/**
 * The model that answered the latest reply in `thread`, as the agent reported it when the turn
 * finished (`metadata.model`), or `undefined` while no reply has reported one.
 *
 * Every surface (web page, terminal, desktop) names the model this way, because the agent picks the
 * model: `agents/chat.ts` reads `LLM_MODEL` when it runs, and a label written in surface code named
 * the default model whatever `LLM_MODEL` chose (getloopscale/loopzero#164).
 */
export function reportedModel(thread: readonly ReportedReply[]): string | undefined {
  for (let index = thread.length - 1; index >= 0; index--) {
    const message = thread[index]
    if (message?.role !== 'assistant') continue
    const model = (message.metadata as { model?: unknown } | undefined)?.model
    if (typeof model === 'string' && model !== '') return model
  }
  return undefined
}
