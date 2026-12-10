import { describe, expect, it } from 'vitest'

import type { StreamEvent } from './agent-sse-handler.js'
import type { AgentStreamEvent } from './agent-stream-events.js'
import type { BoundaryTurnOutcome, BoundaryTurnRunner } from './boundary-turn.js'
import { turnEventStream } from './turn-event-stream.js'
import type { PricedTurnUsage } from '../usage/turn-usage.js'

const DONE: AgentStreamEvent = {
  type: 'done',
  result: 'hi there',
  usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  durationMs: 7,
}

const USAGE: PricedTurnUsage = { inputTokens: 10, outputTokens: 4, model: 'p/m', costUsd: 0.02 }

/** A runner that emits `events` and resolves with `outcome`. */
function runnerOf(
  events: readonly AgentStreamEvent[],
  outcome: BoundaryTurnOutcome,
): BoundaryTurnRunner {
  return async (_message, emit) => {
    for (const event of events) emit(event)
    return outcome
  }
}

async function drain(source: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = []
  for await (const event of source) out.push(event)
  return out
}

const live = (): AbortSignal => new AbortController().signal

describe('turnEventStream', () => {
  it("enriches the run's done with the turn's usage, model and cost", async () => {
    const runner = runnerOf([{ type: 'text_delta', content: 'hi' }, DONE], {
      ok: true,
      usage: USAGE,
    })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([
      { type: 'text_delta', content: 'hi' },
      {
        ...DONE,
        usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
        model: 'p/m',
        cost: 0.02,
      },
    ])
  })

  it('closes a finished turn whose runner sent no done with one carrying its usage', async () => {
    // A local SDK run streams no terminal status, so its runner never emits a done (2026-12-09).
    const runner = runnerOf([{ type: 'text_delta', content: 'hi' }], { ok: true, usage: USAGE })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([
      { type: 'text_delta', content: 'hi' },
      {
        type: 'done',
        result: '',
        durationMs: expect.any(Number),
        usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 },
        model: 'p/m',
        cost: 0.02,
      },
    ])
  })

  it('adds no done to a cancelled turn whose runner sent none', async () => {
    const runner = runnerOf([{ type: 'text_delta', content: 'hi' }], {
      ok: true,
      cancelled: true,
      usage: USAGE,
    })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([{ type: 'text_delta', content: 'hi' }])
  })

  it('leaves the cost out of the done of an unpriced turn', async () => {
    const unpriced: PricedTurnUsage = {
      inputTokens: 1,
      outputTokens: 1,
      model: 'p/m',
      costUnpriced: true,
    }
    const runner = runnerOf([{ ...DONE, cost: 3 } as AgentStreamEvent], {
      ok: true,
      usage: unpriced,
    })

    const [done] = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(done).not.toHaveProperty('cost')
    expect(done).toMatchObject({ model: 'p/m', usage: { totalTokens: 2 } })
  })

  it('passes the done through unchanged when the turn has no usage', async () => {
    const runner = runnerOf([DONE], { ok: true })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([DONE])
  })

  it('keeps the events that followed the done after it, in order', async () => {
    const after: AgentStreamEvent = { type: 'task_progress', text: 'tidy' }
    const runner = runnerOf([DONE, after], { ok: true, usage: USAGE })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events.map((event) => event.type)).toEqual(['done', 'task_progress'])
  })

  it('tells onUsage the usage of a finished turn, once', async () => {
    const seen: PricedTurnUsage[] = []
    const runner = runnerOf([DONE], { ok: true, usage: USAGE })

    await drain(
      turnEventStream(runner, 'hi', { signal: live(), onUsage: (usage) => seen.push(usage) }),
    )

    expect(seen).toEqual([USAGE])
  })

  it('ends a failed turn that streamed no error with one turn_failed error', async () => {
    const runner = runnerOf([{ type: 'text_delta', content: 'par' }], {
      ok: false,
      code: 'turn_failed',
      reason: 'the provider closed the connection',
    })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events.at(-1)).toEqual({
      type: 'error',
      code: 'turn_failed',
      message: 'the turn failed: the provider closed the connection',
      retryable: false,
    })
  })

  it('adds no second error to a failed turn that streamed its own', async () => {
    const streamed: AgentStreamEvent = {
      type: 'error',
      code: 'AGENT_ERROR',
      message: 'x',
      retryable: false,
    }
    const runner = runnerOf([streamed], {
      ok: false,
      code: 'turn_failed',
      reason: 'the run streamed an error',
    })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([streamed])
  })

  it('adds no error to a cancelled turn', async () => {
    const runner = runnerOf([], {
      ok: false,
      code: 'turn_cancelled',
      reason: 'the turn was cancelled',
    })

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([])
  })

  it('ends a runner that rejects with a turn_failed error carrying its message', async () => {
    const runner: BoundaryTurnRunner = async () => {
      throw new Error('the session store refused the turn')
    }

    const events = await drain(turnEventStream(runner, 'hi', { signal: live() }))

    expect(events).toEqual([
      {
        type: 'error',
        code: 'turn_failed',
        message: 'the turn failed: the session store refused the turn',
        retryable: false,
      },
    ])
  })

  it('aborts the turn it started when the reader stops before the turn answered', async () => {
    let turnSignal: AbortSignal | undefined
    const runner: BoundaryTurnRunner = (_message, emit, signal) => {
      turnSignal = signal
      emit({ type: 'text_delta', content: 'a' })
      return new Promise<BoundaryTurnOutcome>(() => undefined)
    }
    const iterator = turnEventStream(runner, 'hi', { signal: live() })[Symbol.asyncIterator]()

    await iterator.next()
    await iterator.return?.()

    expect(turnSignal?.aborted).toBe(true)
  })
})
