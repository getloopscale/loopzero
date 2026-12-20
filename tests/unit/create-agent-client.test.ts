/**
 * M44 — createAgentClient: the standalone (no-React) agent client over the AgentClient store.
 * Drives ANY transport with the same API (send/abort/reset/approve/reconnect/subscribe/getState/stream);
 * `stream(input)` yields progressive assistant snapshots.
 */
import { describe, expect, it, vi } from 'vitest'
import type {
  WireTransport as ChatTransport,
  WireMessage as UIMessage,
  WireChunk as UIMessageChunk,
} from 'loopzero-presenter/wire'

import { createAgentClient } from '../../packages/loopzero/src/client/create-agent-client.js'
import {
  InProcessTransport,
  type InProcessRunInput,
} from '../../packages/agents/src/client/in-process-transport.js'
import type {
  AgentTransport,
  ApprovalDecision,
} from '../../packages/agents/src/client/transport.js'

function chunkStream(chunks: Array<Record<string, unknown>>): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c as UIMessageChunk)
      controller.close()
    },
  })
}

const TEXT_TURN = [
  { type: 'start' },
  { type: 'text-start', id: 't0' },
  { type: 'text-delta', id: 't0', delta: 'Hello' },
  { type: 'text-end', id: 't0' },
  { type: 'finish' },
]

function fakeTransport(overrides: Partial<AgentTransport> = {}): AgentTransport {
  return {
    sendMessages: (async () => chunkStream(TEXT_TURN)) as ChatTransport['sendMessages'],
    reconnectToStream: (async () => null) as ChatTransport['reconnectToStream'],
    ...overrides,
  }
}

describe('createAgentClient', () => {
  it('test_stream_yields_progressive_assistant_snapshots_and_final_text', async () => {
    const client = createAgentClient(fakeTransport())
    // Count streaming-status emits independently — the yields come ONLY from streaming emits that
    // carried a message (the first send emit is empty; the terminal 'done' emit must add NO yield).
    let streamingEmits = 0
    const unsub = client.subscribe(() => {
      if (client.getState().status === 'streaming') streamingEmits += 1
    })
    const yielded: UIMessage[] = []
    for await (const message of client.stream({ message: 'hi' })) {
      yielded.push(message)
    }
    unsub()

    expect(yielded.length).toBeGreaterThan(0)
    const text = (yielded.at(-1)?.parts ?? [])
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('')
    expect(text).toBe('Hello')
    // No duplicate-on-final-emit: the terminal 'done' emit does NOT push the (already-yielded) final
    // message. With the empty first send emit not yielded, yields are strictly fewer than streaming
    // emits. (Before the fix, the 'done' push made them EQUAL — this assertion was RED.)
    expect(yielded.length).toBeLessThan(streamingEmits)
  })

  it('test_stream_rejects_on_a_failed_turn', async () => {
    const transport = fakeTransport({
      sendMessages: (async () => {
        throw new Error('boom 500')
      }) as ChatTransport['sendMessages'],
    })
    const client = createAgentClient(transport)
    const iterate = async (): Promise<void> => {
      for await (const _ of client.stream({ message: 'hi' })) {
        /* drain */
      }
    }
    await expect(iterate()).rejects.toThrow(/boom 500/)
  })

  it('test_early_break_unsubscribes_and_aborts_the_turn', async () => {
    // A transport whose stream yields a partial message then never closes — a consumer that breaks early
    // must trigger the generator's return() → finally → unsubscribe + abort (the turn's signal aborts).
    let signal: AbortSignal | undefined
    const transport = fakeTransport({
      sendMessages: (async (opts: { abortSignal?: AbortSignal }) => {
        signal = opts.abortSignal
        return new ReadableStream<UIMessageChunk>({
          start(controller) {
            controller.enqueue({ type: 'start' } as UIMessageChunk)
            controller.enqueue({ type: 'text-start', id: 't0' } as UIMessageChunk)
            controller.enqueue({ type: 'text-delta', id: 't0', delta: 'partial' } as UIMessageChunk)
            // never closes — a live turn
          },
        })
      }) as unknown as ChatTransport['sendMessages'],
    })
    const client = createAgentClient(transport)
    for await (const _ of client.stream({ message: 'hi' })) {
      break // consumer got what it needed
    }
    expect(signal?.aborted).toBe(true)
  })

  it('test_getState_and_subscribe_reflect_status_transitions', async () => {
    const client = createAgentClient(fakeTransport())
    const seen: string[] = []
    const unsub = client.subscribe(() => seen.push(client.getState().status))
    client.send({ message: 'hi' })
    await new Promise<void>((r) => {
      const u = client.subscribe(() => {
        if (client.getState().status !== 'streaming') {
          u()
          r()
        }
      })
    })
    unsub()
    expect(seen).toContain('streaming')
    expect(client.getState().status).toBe('done')
  })

  it('test_getState_thread_accumulates_conversation_across_sends_no_react', async () => {
    // M46 — the React-FREE client surfaces the full conversation `thread` via getState(), so a TUI /
    // vanilla consumer renders history + in-flight WITHOUT hand-rolling a transcript.
    const client = createAgentClient(fakeTransport())
    const settle = () =>
      new Promise<void>((r) => {
        const u = client.subscribe(() => {
          if (client.getState().status === 'done') {
            u()
            r()
          }
        })
      })
    client.send({ message: 'one' })
    await settle()
    client.send({ message: 'two' })
    await settle()
    const roles = client.getState().thread.map((m) => m.role)
    expect(roles).toEqual(['user', 'assistant', 'user', 'assistant'])
  })

  it('test_approve_routes_to_transport', async () => {
    const approve = vi.fn(async (_id: string, _d: ApprovalDecision) => undefined)
    const client = createAgentClient(fakeTransport({ approve }))
    await client.approve('a1', { approved: true })
    expect(approve).toHaveBeenCalledWith('a1', { approved: true })
  })

  it('test_context_option_reaches_the_transport', async () => {
    let seenContext: unknown
    const run = (input: InProcessRunInput): AsyncGenerator<UIMessageChunk> =>
      (async function* () {
        seenContext = input.context
        yield { type: 'finish' } as UIMessageChunk
      })()
    const client = createAgentClient(new InProcessTransport({ run }), {
      context: () => ({ metadata: { tenant: 'acme' } }),
    })
    for await (const _ of client.stream({ message: 'hi' })) {
      /* drain */
    }
    expect(seenContext).toEqual({ tenant: 'acme' })
  })
})
