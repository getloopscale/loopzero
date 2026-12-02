import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from '../bridge/agent-stream-events.js'
import type { SdkTimelineEvent } from '../bridge/sdk-timeline.js'
import type { TimelineTurnAgent, TimelineTurnRun } from '../bridge/timeline-turn.js'
import { createSessionStore } from './session-store.js'
import { timelineSessionTurn } from './timeline-session-turn.js'

type SessionAgent = TimelineTurnAgent & { readonly runs: TimelineTurnRun[] }

/** An agent whose every run yields `timeline` and waits with `finished` (or never, with `hold`). */
function sessionAgent(
  timeline: readonly SdkTimelineEvent[],
  hold?: Promise<void>,
): SessionAgent & { cancels: number } {
  const agent = {
    runs: [] as TimelineTurnRun[],
    cancels: 0,
    send: async (): Promise<TimelineTurnRun> => {
      const run: TimelineTurnRun = {
        async *stream() {},
        async *events() {
          yield* timeline
          if (hold !== undefined) await hold
        },
        wait: async () => ({
          status: 'finished',
          usage: { inputTokens: 2, outputTokens: 3 },
          cost: { amountUsd: 0.5 },
        }),
        cancel: async () => {
          agent.cancels += 1
        },
      }
      agent.runs.push(run)
      return run
    },
  }
  return agent
}

describe('timelineSessionTurn', () => {
  it("runs a session turn through the run's timeline, masked, with the priced usage", async () => {
    const agent = sessionAgent([
      { kind: 'delta', update: { type: 'text-delta', text: 'key sekret' } },
    ])
    const store = createSessionStore<SessionAgent>({
      build: async () => agent,
      dispose: async () => undefined,
      runTurn: timelineSessionTurn({ secrets: ['sekret'], model: 'p/m' }),
    })
    const events: AgentStreamEvent[] = []

    const outcome = await store.run('s1', 'hi', (event) => events.push(event), {})
    await store.close()

    expect(events).toEqual([{ type: 'text_delta', content: 'key [redacted]' }])
    expect(outcome).toEqual({
      ok: true,
      usage: { inputTokens: 2, outputTokens: 3, model: 'p/m', costUsd: 0.5 },
    })
  })

  it("cancels the run itself when the session's turn is interrupted", async () => {
    let release: () => void = () => undefined
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const agent = sessionAgent([{ kind: 'delta', update: { type: 'text-delta', text: 'a' } }], hold)
    const store = createSessionStore<SessionAgent>({
      build: async () => agent,
      dispose: async () => undefined,
      runTurn: timelineSessionTurn(),
    })
    let interrupted: 'cancelled' | 'no_turn' | undefined
    const running = store.run(
      's1',
      'hi',
      (event) => {
        if (event.type === 'text_delta') interrupted = store.interrupt('s1')
      },
      {},
    )

    release()
    const outcome = await running
    await store.close()

    expect(interrupted).toBe('cancelled')
    expect(agent.cancels).toBe(1)
    expect(outcome).toEqual({ ok: false, code: 'interrupted' })
  })
})
