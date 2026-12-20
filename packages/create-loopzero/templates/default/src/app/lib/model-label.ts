import { type UIMessage } from 'loopzero/client'

/**
 * The model that answered the latest reply in `thread`, as the server reported it when the turn
 * finished (`metadata.model`), or `undefined` while no reply has reported one.
 *
 * The label comes from the server because the server picks the model: `agents/chat.ts` reads
 * `LLM_MODEL` when it runs, and the browser bundle never sees that variable. A label written in
 * client code named the default model whatever `LLM_MODEL` chose (getloopscale/loopzero#164).
 */
export function reportedModel(thread: readonly UIMessage[]): string | undefined {
  for (let index = thread.length - 1; index >= 0; index--) {
    const message = thread[index]
    if (message?.role !== 'assistant') continue
    const model = (message.metadata as { model?: unknown } | undefined)?.model
    if (typeof model === 'string' && model !== '') return model
  }
  return undefined
}
