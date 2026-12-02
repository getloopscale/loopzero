import { describe, expect, it } from 'vitest'

import type {
  KnowledgeExtractionInput,
  KnowledgeExtractionResult,
  KnowledgeExtractor,
} from '../../src/knowledge/knowledge-extractor.js'
import {
  createKnowledgeScribe,
  KnowledgeScribeConfigError,
  type ScribeAdmission,
} from '../../src/knowledge/knowledge-scribe.js'

/** An extractor that records what it was asked and answers an empty result, or fails on demand. */
function fakeExtractor(
  fail: (input: KnowledgeExtractionInput) => boolean = () => false,
): KnowledgeExtractor & {
  seen: string[]
  running: number
  maxRunning: number
} {
  const fake = {
    seen: [] as string[],
    running: 0,
    maxRunning: 0,
    extract: async (input: KnowledgeExtractionInput): Promise<KnowledgeExtractionResult> => {
      fake.running += 1
      fake.maxRunning = Math.max(fake.maxRunning, fake.running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      fake.running -= 1
      fake.seen.push(input.conversationId)
      if (fail(input)) throw new Error(`model down for ${input.conversationId}`)
      return {
        conversationId: input.conversationId,
        facts: [],
        commitments: [],
        superseded: [],
        skipped: [],
      }
    },
  }
  return fake
}

const turn = (conversationId: string, text = 'Ana works at Acme.'): KnowledgeExtractionInput => ({
  conversationId,
  messages: [{ role: 'user', text }],
})

describe('the knowledge scribe', () => {
  it('reads queued conversations in the background, one at a time, and reports each result', async () => {
    const extractor = fakeExtractor()
    const results: string[] = []
    const scribe = createKnowledgeScribe({
      extractor,
      onResult: (result) => results.push(result.conversationId),
    })

    const admissions = ['a', 'b', 'c'].map((id) => scribe.observe(turn(id)))

    expect(admissions).toEqual(['queued', 'queued', 'queued'])
    expect(extractor.seen).toEqual([])
    expect(scribe.status().pending).toBe(3)
    await scribe.idle()
    expect(results).toEqual(['a', 'b', 'c'])
    expect(extractor.maxRunning).toBe(1)
    expect(scribe.status()).toMatchObject({
      pending: 0,
      runsToday: 3,
      totals: { extracted: 3, failed: 0 },
    })
  })

  it("refuses a conversation over the day's run budget, and starts a new budget the next UTC day", async () => {
    let clock = Date.parse('2026-12-02T23:59:00Z')
    const extractor = fakeExtractor()
    const refused: string[] = []
    const scribe = createKnowledgeScribe({
      extractor,
      maxRunsPerDay: 2,
      now: () => clock,
      onRefused: (reason, id) => refused.push(`${reason}:${id}`),
    })

    const today = ['a', 'b', 'c'].map((id) => scribe.observe(turn(id)))
    await scribe.idle()
    clock = Date.parse('2026-12-03T00:00:01Z')
    const tomorrow = scribe.observe(turn('d'))
    await scribe.idle()

    expect(today).toEqual<ScribeAdmission[]>(['queued', 'queued', 'budget_exhausted'])
    expect(tomorrow).toBe('queued')
    expect(extractor.seen).toEqual(['a', 'b', 'd'])
    expect(refused).toEqual(['budget_exhausted:c'])
    expect(scribe.status()).toMatchObject({
      day: '2026-12-03',
      runsToday: 1,
      totals: { refused: { budget_exhausted: 1 } },
    })
  })

  it("refuses a conversation over the day's character budget without calling the model", async () => {
    const extractor = fakeExtractor()
    const scribe = createKnowledgeScribe({ extractor, maxCharsPerDay: 30 })

    const first = scribe.observe(turn('a', 'x'.repeat(20)))
    const second = scribe.observe(turn('b', 'y'.repeat(20)))
    const third = scribe.observe(turn('c', 'z'.repeat(10)))
    await scribe.idle()

    expect([first, second, third]).toEqual(['queued', 'budget_exhausted', 'queued'])
    expect(extractor.seen).toEqual(['a', 'c'])
    expect(scribe.status().charsToday).toBe(30)
  })

  it('reads nothing while turned off, starts off when asked to, and reads again once turned on', async () => {
    const extractor = fakeExtractor()
    const scribe = createKnowledgeScribe({ extractor, enabled: false })

    const whileOff = scribe.observe(turn('a'))
    scribe.setEnabled(true)
    const whileOn = scribe.observe(turn('b'))
    scribe.setEnabled(false)
    await scribe.idle()

    expect([whileOff, whileOn]).toEqual(['disabled', 'queued'])
    // Turning it off lets what was already queued finish.
    expect(extractor.seen).toEqual(['b'])
    expect(scribe.status()).toMatchObject({
      enabled: false,
      runsToday: 1,
      totals: { refused: { disabled: 1 } },
    })
  })

  it('refuses a conversation when maxPending are waiting, and one with no text', () => {
    const scribe = createKnowledgeScribe({ extractor: fakeExtractor(), maxPending: 2 })

    const admissions = [
      scribe.observe(turn('a')),
      scribe.observe(turn('b')),
      scribe.observe(turn('c')),
      scribe.observe(turn('d', '   ')),
    ]

    expect(admissions).toEqual(['queued', 'queued', 'queue_full', 'empty'])
  })

  it('reports a failed extraction through onError and the status, and goes on with the next one', async () => {
    const extractor = fakeExtractor((input) => input.conversationId === 'a')
    const errors: string[] = []
    const results: string[] = []
    const scribe = createKnowledgeScribe({
      extractor,
      onError: (error, id) => errors.push(`${id}: ${(error as Error).message}`),
      onResult: (result) => results.push(result.conversationId),
    })

    scribe.observe(turn('a'))
    scribe.observe(turn('b'))
    await scribe.idle()

    expect(errors).toEqual(['a: model down for a'])
    expect(results).toEqual(['b'])
    expect(scribe.status()).toMatchObject({
      lastError: 'model down for a',
      totals: { extracted: 1, failed: 1 },
    })
  })

  it('rejects a bound that is not a positive integer', () => {
    for (const bound of [{ maxRunsPerDay: 0 }, { maxCharsPerDay: 1.5 }, { maxPending: -1 }]) {
      expect(() => createKnowledgeScribe({ extractor: fakeExtractor(), ...bound })).toThrow(
        KnowledgeScribeConfigError,
      )
    }
  })
})
