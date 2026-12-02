import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from './agent-stream-events.js'
import {
  createBoundaryTurnRunner,
  runBoundaryTurn,
  type AgentTurnBoundary,
} from './boundary-turn.js'
import type { AgentTurnAgent, AgentTurnRun } from './run-agent-turn.js'

type WaitResult = Awaited<ReturnType<AgentTurnRun['wait']>>

interface FakeRun {
  readonly messages?: readonly unknown[]
  readonly result?: WaitResult
  readonly send?: () => Promise<AgentTurnRun>
}

/** An agent of the `AgentTurnAgent` port whose one run streams `messages` and waits with `result`. */
function fakeAgent(options: FakeRun = {}): { agent: AgentTurnAgent; runIds: string[] } {
  const runIds: string[] = []
  const agent: AgentTurnAgent = {
    send: async () => {
      if (options.send !== undefined) return options.send()
      return {
        stream: () =>
          (async function* () {
            for (const message of options.messages ?? []) yield message as { type: string }
          })(),
        wait: async () => options.result ?? { status: 'finished' },
        cancel: async () => undefined,
      }
    },
  }
  return { agent, runIds }
}

const boundaryOf =
  (agent: AgentTurnAgent): AgentTurnBoundary =>
  (work) =>
    work(agent)

const ASSISTANT = (text: string): unknown => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text }] },
})

describe('runBoundaryTurn', () => {
  it('ends ok with no usage when no model is given, even when the run reported one', async () => {
    const { agent } = fakeAgent({
      result: { status: 'finished', usage: { inputTokens: 3, outputTokens: 4 } },
    })

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
    })

    expect(outcome).toEqual({ ok: true })
  })

  it("carries the run's priced usage under the model when a model is given", async () => {
    const { agent } = fakeAgent({
      result: {
        status: 'finished',
        usage: { inputTokens: 3, outputTokens: 4 },
        cost: { amountUsd: 0.5 },
      },
    })

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      model: 'p/m',
    })

    expect(outcome).toEqual({
      ok: true,
      usage: { inputTokens: 3, outputTokens: 4, model: 'p/m', costUsd: 0.5 },
    })
  })

  it('records zero tokens, unpriced, when the run reported no token count', async () => {
    const { agent } = fakeAgent()

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      model: 'p/m',
    })

    expect(outcome).toEqual({
      ok: true,
      usage: { inputTokens: 0, outputTokens: 0, model: 'p/m', costUnpriced: true },
    })
  })

  it('reports a run the SDK ended as cancelled as a finished turn marked cancelled', async () => {
    const { agent } = fakeAgent({
      result: { status: 'cancelled', usage: { inputTokens: 1, outputTokens: 2 } },
    })

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      model: 'p/m',
    })

    expect(outcome).toEqual({
      ok: true,
      cancelled: true,
      usage: { inputTokens: 1, outputTokens: 2, model: 'p/m', costUnpriced: true },
    })
  })

  it('masks a configured value inside the model id of the usage record', async () => {
    const { agent } = fakeAgent()

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      model: 'p/key-sekret',
      secrets: ['sekret'],
    })

    expect(outcome).toMatchObject({ ok: true, usage: { model: 'p/key-[redacted]' } })
  })

  it('builds no agent and ends turn_cancelled when the signal is already aborted', async () => {
    let built = 0
    const controller = new AbortController()
    controller.abort()

    const outcome = await runBoundaryTurn({
      withAgent: async (work) => {
        built += 1
        return work(fakeAgent().agent)
      },
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      signal: controller.signal,
    })

    expect(outcome).toEqual({
      ok: false,
      code: 'turn_cancelled',
      reason: 'the turn was cancelled before it started',
    })
    expect(built).toBe(0)
  })

  it('turns a boundary that throws into turn_failed with its message masked', async () => {
    const outcome = await runBoundaryTurn({
      withAgent: async () => {
        throw new Error('dispose failed for key sekret')
      },
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      secrets: ['sekret'],
    })

    expect(outcome).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'dispose failed for key [redacted]',
    })
  })

  it("masks a configured value in the reason of a run's streamed error", async () => {
    const { agent } = fakeAgent({
      messages: [{ type: 'error', code: 'provider', message: 'bad key sekret' }],
    })

    const outcome = await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: () => undefined,
      secrets: ['sekret'],
    })

    expect(outcome).toEqual({
      ok: false,
      code: 'turn_failed',
      reason: 'the run streamed an error (provider: bad key [redacted])',
    })
  })

  it('emits the translated events of the run, masked', async () => {
    const { agent } = fakeAgent({ messages: [ASSISTANT('the key is sekret')] })
    const events: AgentStreamEvent[] = []

    await runBoundaryTurn({
      withAgent: boundaryOf(agent),
      message: 'hi',
      runId: 'r1',
      emit: (event) => events.push(event),
      secrets: ['sekret'],
    })

    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event as { content: string }).content)
      .join('')
    expect(text).toBe('the key is [redacted]')
  })
})

describe('createBoundaryTurnRunner', () => {
  it('gives every turn a run id of its own', async () => {
    const runIds: string[] = []
    const { agent } = fakeAgent({ messages: [{ type: 'system', agent_id: 'a', model: 'm' }] })
    const runner = createBoundaryTurnRunner(boundaryOf(agent))
    const collect = (event: AgentStreamEvent): void => {
      if (event.type === 'run_started') runIds.push(event.runId)
    }

    const first = await runner('one', collect)
    const second = await runner('two', collect)

    expect(first).toEqual({ ok: true })
    expect(second).toEqual({ ok: true })
    expect(runIds).toHaveLength(2)
    expect(runIds[0]).not.toBe(runIds[1])
  })

  it('passes its model and secrets to every turn', async () => {
    const { agent } = fakeAgent()
    const runner = createBoundaryTurnRunner(boundaryOf(agent), {
      model: 'p/sekret',
      secrets: ['sekret'],
    })

    const outcome = await runner('hi', () => undefined)

    expect(outcome).toMatchObject({ ok: true, usage: { model: 'p/[redacted]' } })
  })

  it('cancels a turn whose signal aborts before it starts', async () => {
    const controller = new AbortController()
    controller.abort()
    const runner = createBoundaryTurnRunner(boundaryOf(fakeAgent().agent))

    const outcome = await runner('hi', () => undefined, controller.signal)

    expect(outcome).toMatchObject({ ok: false, code: 'turn_cancelled' })
  })
})
