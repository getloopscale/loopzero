import type { AgentOutputEvent, ToolRefusal } from '../agent-output-event.js'
import type { WireChunk } from '../wire/chunk-schema.js'
import { WIRE_ERROR_CODE_PART, WIRE_TOOL_REFUSAL_PART } from '../wire/constants.js'
import { readToolRefusalPart } from '../wire/read-message-stream.js'

import { fromWireChunk } from './from-wire-chunk.js'

/** A stateful reader of the wire: carries what `fromWireChunk` asks its caller to thread. */
export interface WireReader {
  /** Translate one frame. Carries tool names, refusals and a pending error code across frames. */
  read(chunk: WireChunk): AgentOutputEvent[]
}

function codeOf(chunk: WireChunk): string | undefined {
  const data = (chunk as { data?: unknown }).data
  if (typeof data !== 'object' || data === null) return undefined
  const code = (data as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** Put the refusal announced for this call on its failed result (getloopscale/loopzero#163). */
function withRefusal(
  events: AgentOutputEvent[],
  refusals: Map<string, ToolRefusal>,
): AgentOutputEvent[] {
  return events.map((e) => {
    if (e.type !== 'tool-result' || e.isError !== true) return e
    const refusal = refusals.get(e.callId)
    if (refusal === undefined) return e
    refusals.delete(e.callId)
    return { ...e, refusal }
  })
}

/**
 * Create a reader that remembers `callId → toolName`, the refusal a `data-tool-refusal` frame
 * announces for a call (attached to that call's failed result, as `readMessageStream` does), and the
 * `code` of a `data-error-code` frame, attaching that code to the next `error` event and then
 * clearing it.
 */
export function createWireReader(): WireReader {
  const toolNames = new Map<string, string>()
  const refusals = new Map<string, ToolRefusal>()
  let pendingCode: string | undefined

  return {
    read(chunk) {
      if (chunk.type === 'tool-input-available') toolNames.set(chunk.toolCallId, chunk.toolName)
      if (chunk.type === WIRE_ERROR_CODE_PART) {
        pendingCode = codeOf(chunk)
        return []
      }
      if (chunk.type === WIRE_TOOL_REFUSAL_PART) {
        const part = readToolRefusalPart(chunk)
        if (part !== undefined) refusals.set(part.toolCallId, part.refusal)
        return []
      }
      const events = withRefusal(fromWireChunk(chunk, toolNames), refusals)
      if (chunk.type !== 'error') return events
      const code = pendingCode
      pendingCode = undefined
      if (code === undefined) return events
      return events.map((e) => (e.type === 'error' ? { ...e, code } : e))
    },
  }
}
