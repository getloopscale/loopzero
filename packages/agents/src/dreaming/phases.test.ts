import { describe, expect, it } from 'vitest'

import { deepPhase, type DeepPolicy } from './phases.js'
import type { DreamTrace } from './traces.js'

const NOW = Date.parse('2026-12-03T03:00:00.000Z')
const POLICY: DeepPolicy = {
  maxPromotions: 10,
  minTraces: 3,
  minSessions: 2,
  minScore: 0,
  minGrounding: 0.6,
  maxMemoryChars: 300,
  recencyHalfLifeDays: 14,
}

const trace = (id: string, session: string, text: string): DreamTrace => ({
  id,
  text,
  at: new Date(NOW - 3_600_000).toISOString(),
  session,
  origin: 'interactive',
  trusted: true,
  source: `turns.jsonl#L${id}`,
})

const judge = (traces: readonly DreamTrace[], text: string) =>
  deepPhase({
    proposals: [{ text, evidence: traces.map((entry) => entry.id), importance: 5 }],
    traces,
    memories: [],
    policy: POLICY,
    now: NOW,
    redact: (value) => value,
  })

describe('the deep phase gates', () => {
  it('refuses a memory that only one session repeats', () => {
    const traces = ['a', 'b', 'c'].map((id) => trace(id, 'telegram/s1', 'climbing gym tonight'))

    const judged = judge(traces, 'The owner goes to the climbing gym.')

    expect(judged.rejected).toEqual({ single_session: 1 })
    expect(judged.promoted).toEqual([])
  })

  it('keeps the same memory once a second session repeats it', () => {
    const traces = [
      trace('a', 'telegram/s1', 'climbing gym tonight'),
      trace('b', 'telegram/s1', 'climbing gym again'),
      trace('c', 'webchat/s2', 'the climbing gym was full'),
    ]

    const judged = judge(traces, 'The owner goes to the climbing gym.')

    expect(judged.promoted).toEqual([expect.objectContaining({ traces: 3, sessions: 2 })])
  })

  it('refuses a memory whose words are mostly absent from the turns it cites', () => {
    const traces = ['a', 'b', 'c'].map((id, index) =>
      trace(id, `s${String(index)}`, 'climbing gym tonight'),
    )

    const judged = judge(traces, 'The owner adores sailing yachts across oceans.')

    expect(judged.rejected).toEqual({ ungrounded: 1 })
  })
})
