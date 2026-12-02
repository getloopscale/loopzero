import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from './agent-stream-events.js'
import type { SdkMessage } from './event-translator.js'
import type { SdkTimelineEvent } from './sdk-timeline.js'
import {
  runOutcome,
  runTimelineTurn,
  type TimelineTurnAgent,
  type TimelineTurnOptions,
  type TimelineTurnRun,
} from './timeline-turn.js'

const message = (value: unknown): SdkMessage => value as SdkMessage
const THINKING = message({ type: 'thinking', text: 'hmm' })
const ASSISTANT = message({
  type: 'assistant',
  message: { content: [{ type: 'text', text: 'one ' }] },
})

/** A live delta, a thinking message, the completed text marked as already streamed, one more delta. */
const TIMELINE: readonly SdkTimelineEvent[] = [
  { kind: 'delta', update: { type: 'text-delta', text: 'one ' } },
  { kind: 'message', message: THINKING },
  { kind: 'message', message: ASSISTANT, textAlreadyStreamed: true },
  { kind: 'delta', update: { type: 'text-delta', text: 'two' } },
]

type WaitResult = Awaited<ReturnType<TimelineTurnRun['wait']>>

function timelineRun(
  events: readonly SdkTimelineEvent[] | undefined,
  result: WaitResult = { status: 'finished' },
  streamed: readonly SdkMessage[] = [],
): TimelineTurnRun & { cancels: number } {
  const run = {
    cancels: 0,
    async *stream() {
      yield* streamed
    },
    wait: async () => result,
    cancel: async () => {
      run.cancels += 1
    },
    ...(events === undefined
      ? {}
      : {
          async *events() {
            yield* events
          },
        }),
  }
  return run
}

function agentOf(run: TimelineTurnRun): TimelineTurnAgent {
  return { send: async () => run }
}

function options(
  emit: (event: AgentStreamEvent) => void,
  extra: Partial<TimelineTurnOptions> = {},
): TimelineTurnOptions {
  return {
    message: 'hi',
    runId: 'r1',
    signal: new AbortController().signal,
    emit,
    onRun: () => undefined,
    onEventsEnded: () => undefined,
    ...extra,
  }
}

describe('runTimelineTurn', () => {
  it("translates the run's timeline, live deltas included, in order", async () => {
    const events: AgentStreamEvent[] = []

    const outcome = await runTimelineTurn(
      agentOf(timelineRun(TIMELINE)),
      options((event) => events.push(event)),
    )

    expect(outcome).toEqual({ ok: true })
    expect(events).toEqual([
      { type: 'text_delta', content: 'one ' },
      { type: 'thinking', content: 'hmm' },
      { type: 'text_delta', content: 'two' },
    ])
  })

  it('falls back to the stream messages when the run has no timeline', async () => {
    const events: AgentStreamEvent[] = []

    await runTimelineTurn(
      agentOf(timelineRun(undefined, { status: 'finished' }, [ASSISTANT])),
      options((event) => events.push(event)),
    )

    expect(events).toEqual([{ type: 'text_delta', content: 'one ' }])
  })

  it('hands the run over once sent, and reports the end of its events before the outcome', async () => {
    const run = timelineRun(TIMELINE)
    const order: string[] = []

    await runTimelineTurn(
      agentOf(run),
      options(() => undefined, {
        onRun: (handed) => {
          order.push(handed === run ? 'run' : 'other run')
        },
        onEventsEnded: () => order.push('events ended'),
      }),
    )

    expect(order).toEqual(['run', 'events ended'])
  })

  it('masks every configured value in the events it emits', async () => {
    const events: AgentStreamEvent[] = []
    const timeline: SdkTimelineEvent[] = [
      { kind: 'delta', update: { type: 'text-delta', text: 'key sekret here' } },
    ]

    await runTimelineTurn(
      agentOf(timelineRun(timeline)),
      options((event) => events.push(event), { secrets: ['sekret'] }),
    )

    const text = events.map((event) => (event as { content?: string }).content ?? '').join('')
    expect(text).toBe('key [redacted] here')
  })

  it('drops the text the mask still holds when the turn was interrupted', async () => {
    const controller = new AbortController()
    const events: AgentStreamEvent[] = []
    const timeline: SdkTimelineEvent[] = [
      // `sek` could still grow into the secret, so the mask holds it back.
      { kind: 'delta', update: { type: 'text-delta', text: 'a sek' } },
    ]
    const run = timelineRun(timeline)
    const agent: TimelineTurnAgent = {
      send: async () => {
        controller.abort()
        return run
      },
    }

    await runTimelineTurn(
      agent,
      options((event) => events.push(event), { secrets: ['sekret'], signal: controller.signal }),
    )

    const text = events.map((event) => (event as { content?: string }).content ?? '').join('')
    expect(text).not.toContain('sek')
  })

  it('fails the turn on a streamed error even when the run reports it finished', async () => {
    const timeline: SdkTimelineEvent[] = [
      { kind: 'message', message: message({ type: 'status', status: 'ERROR', message: 'boom' }) },
    ]
    const events: AgentStreamEvent[] = []

    const outcome = await runTimelineTurn(
      agentOf(timelineRun(timeline, { status: 'finished' })),
      options((event) => events.push(event)),
    )

    expect(events).toEqual([
      { type: 'error', code: 'AGENT_ERROR', message: 'boom', retryable: false },
    ])
    expect(outcome).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'the run streamed an error (AGENT_ERROR: boom)',
    })
  })

  it("masks a configured value in a failed run's reason", async () => {
    const outcome = await runTimelineTurn(
      agentOf(timelineRun([], { status: 'error' })),
      options(() => undefined, { secrets: ['error'] }),
    )

    expect(outcome).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'the run ended with status [redacted]',
    })
  })

  it('carries the priced usage under the masked model when a model is given', async () => {
    const outcome = await runTimelineTurn(
      agentOf(
        timelineRun([], {
          status: 'finished',
          usage: { inputTokens: 5, outputTokens: 6 },
          cost: { amountUsd: 0.25 },
        }),
      ),
      options(() => undefined, { model: 'p/sekret', secrets: ['sekret'] }),
    )

    expect(outcome).toEqual({
      ok: true,
      usage: { inputTokens: 5, outputTokens: 6, model: 'p/[redacted]', costUsd: 0.25 },
    })
  })

  it('rejects with what the agent throws, for the session store to answer', async () => {
    const agent: TimelineTurnAgent = {
      send: async () => {
        throw new Error('the provider refused the request')
      },
    }

    await expect(
      runTimelineTurn(
        agent,
        options(() => undefined),
      ),
    ).rejects.toThrow('the provider refused the request')
  })
})

describe('runOutcome', () => {
  const result: WaitResult = {
    status: 'finished',
    usage: { inputTokens: 1, outputTokens: 2 },
    cost: { amountUsd: 0.1 },
  }

  it('carries the usage record of a finished run when a model is given', () => {
    expect(runOutcome(result, undefined, 'p/m')).toEqual({
      ok: true,
      usage: { inputTokens: 1, outputTokens: 2, model: 'p/m', costUsd: 0.1 },
    })
  })

  it('has no usage without a model', () => {
    expect(runOutcome(result, undefined)).toEqual({ ok: true })
  })

  it('fails a run that ended with status error', () => {
    expect(runOutcome({ ...result, status: 'error' }, undefined, 'p/m')).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'the run ended with status error',
    })
  })

  it('fails a run that streamed an error, whatever its status', () => {
    expect(runOutcome(result, 'provider_error', 'p/m')).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'the run streamed an error (provider_error)',
    })
  })

  it('treats a run the SDK ended as cancelled as finished', () => {
    expect(runOutcome({ status: 'cancelled' }, undefined)).toEqual({ ok: true })
  })
})
