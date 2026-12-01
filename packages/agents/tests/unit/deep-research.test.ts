import type { WebSearchResult } from 'loopzero-sdk-tools'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'

import {
  DeepResearchCancelledError,
  DeepResearchConfigError,
  DeepResearchStageError,
  DeepResearchTimeoutError,
  runDeepResearch,
} from '../../src/research/deep-research.js'
import {
  PassagesSchema,
  PlanSchema,
  type ReportSchema,
} from '../../src/research/research-report.js'
import type {
  DeepResearchOptions,
  ResearchGenerate,
  ResearchPage,
} from '../../src/research/research-types.js'

/** Two pages, each holding one sentence the fake model quotes. */
const PAGES: Record<string, ResearchPage> = {
  'https://a.example/tea': {
    title: 'Tea origins',
    text: 'Intro line.\nGreen and black tea come from the same plant, Camellia sinensis.\nOther text.',
  },
  'https://b.example/brew': {
    title: 'Brewing',
    text: 'Black tea is usually brewed with water at about 95 degrees Celsius.',
  },
}

const QUOTES: Record<string, string> = {
  'https://a.example/tea': 'Green and black tea come from the same plant, Camellia sinensis.',
  'https://b.example/brew': 'Black tea is usually brewed with water at about 95 degrees Celsius.',
}

interface FakeOptions {
  /** The quote the model claims for a page; default `QUOTES`. */
  readonly quotes?: Record<string, string>
  /** What the writer answers; default two claims citing passages 1 and 2. */
  readonly report?: z.infer<typeof ReportSchema>
  readonly plan?: () => Promise<unknown>
  readonly write?: () => Promise<unknown>
}

/** A model that dispatches on the schema it is asked for, as the real port does. */
function fakeGenerate(options: FakeOptions = {}): ResearchGenerate & { calls: string[] } {
  const calls: string[] = []
  const generate = (prompt: string, schema: z.ZodType): Promise<unknown> => {
    if (schema === PlanSchema) {
      calls.push('plan')
      return (
        options.plan?.() ??
        Promise.resolve({ subQuestions: ['Where does tea come from?', 'How is black tea brewed?'] })
      )
    }
    if (schema === PassagesSchema) {
      const url = /\((https:[^)]+)\)/.exec(prompt)?.[1] ?? ''
      calls.push(`passages ${url}`)
      const quote = (options.quotes ?? QUOTES)[url]
      return Promise.resolve({ passages: quote === undefined ? [] : [{ quote, subQuestion: 1 }] })
    }
    calls.push('write')
    return (
      options.write?.() ??
      Promise.resolve(
        options.report ?? {
          summary: [{ text: 'Green and black tea share one plant.', passages: [1] }],
          sections: [
            {
              heading: 'Brewing',
              claims: [{ text: 'Black tea is brewed near 95 C.', passages: [2] }],
            },
          ],
          gaps: [],
        },
      )
    )
  }
  return Object.assign(generate, { calls })
}

function searchOver(results: Record<string, WebSearchResult[]>, log: string[] = []) {
  return (query: string): Promise<WebSearchResult[]> => {
    log.push(query)
    return Promise.resolve(results[query] ?? [])
  }
}

const RESULTS: Record<string, WebSearchResult[]> = {
  'Where does tea come from?': [
    { title: 'Tea origins', url: 'https://a.example/tea#top', snippet: '' },
  ],
  'How is black tea brewed?': [{ title: 'Brewing', url: 'https://b.example/brew', snippet: '' }],
}

function readPages(read: string[] = []) {
  return (url: string): Promise<ResearchPage> => {
    read.push(url)
    const page = PAGES[url]
    return page === undefined ? Promise.reject(new Error('HTTP 404')) : Promise.resolve(page)
  }
}

function options(overrides: Partial<DeepResearchOptions> = {}): DeepResearchOptions {
  return {
    question: 'What is tea and how is black tea brewed?',
    search: searchOver(RESULTS),
    readSource: readPages(),
    generate: fakeGenerate(),
    ...overrides,
  }
}

const never = <T>(): Promise<T> => new Promise<T>(() => undefined)

describe('runDeepResearch', () => {
  it('writes a report whose every claim cites a numbered source with a verbatim quote', async () => {
    const report = await runDeepResearch(options())

    const claims = [...report.summary, ...report.sections.flatMap((s) => s.claims)]
    expect(claims).toHaveLength(2)
    for (const claim of claims) {
      expect(claim.sourceIds.length).toBeGreaterThan(0)
      for (const { sourceId, quote } of claim.evidence) {
        const source = report.sources.find((s) => s.id === sourceId)
        expect(PAGES[source!.url]!.text).toContain(quote)
      }
    }
    expect(report.sources).toEqual([
      { id: 1, url: 'https://a.example/tea', title: 'Tea origins' },
      { id: 2, url: 'https://b.example/brew', title: 'Brewing' },
    ])
    expect(report.markdown).toContain('- Green and black tea share one plant. [1]')
    expect(report.markdown).toContain('1. [Tea origins](https://a.example/tea)')
  })

  it('never cites a passage the page text does not contain', async () => {
    const generate = fakeGenerate({
      quotes: {
        ...QUOTES,
        'https://a.example/tea': 'Tea was invented in 1920 by a Swiss chemist.',
      },
    })

    const report = await runDeepResearch(options({ generate }))

    expect(report.usage.passagesRejected).toBe(1)
    expect(report.sources.map((s) => s.url)).toEqual(['https://b.example/brew'])
    expect(report.markdown).not.toContain('Swiss chemist')
    // Only one passage was kept, so the writer's citation of passage 2 points at nothing.
    expect(report.usage.claimsDropped).toBe(1)
    expect(report.gaps.join(' ')).toContain('cited no verified passage')
  })

  it('leaves out a claim that cites a passage number that does not exist', async () => {
    const generate = fakeGenerate({
      report: {
        summary: [
          { text: 'Supported.', passages: [1] },
          { text: 'Invented.', passages: [9] },
          { text: 'Uncited.', passages: [] },
          { text: 'Zero is not a passage.', passages: [0] },
        ],
        sections: [],
        gaps: ['Nothing on prices.'],
      },
    })

    const report = await runDeepResearch(options({ generate }))

    expect(report.summary.map((c) => c.text)).toEqual(['Supported.'])
    expect(report.usage.claimsDropped).toBe(3)
    expect(report.gaps).toContain('Nothing on prices.')
  })

  it('runs no more searches than maxSearches and says the budget ran out', async () => {
    const queries: string[] = []

    const report = await runDeepResearch(
      options({ search: searchOver(RESULTS, queries), budget: { maxSearches: 1 } }),
    )

    expect(queries).toEqual(['Where does tea come from?'])
    expect(report.usage.searches).toBe(1)
    expect(report.usage.stoppedBy).toContain('searches')
  })

  it('reads no more pages than maxSources', async () => {
    const read: string[] = []

    const report = await runDeepResearch(
      options({ readSource: readPages(read), budget: { maxSources: 1 } }),
    )

    expect(read).toEqual(['https://a.example/tea'])
    expect(report.usage.stoppedBy).toContain('sources')
  })

  it('turns an unreadable page and a failed search into gaps and goes on', async () => {
    const results = {
      ...RESULTS,
      'Where does tea come from?': [{ title: 'Gone', url: 'https://gone.example/', snippet: '' }],
    }
    const search = (query: string): Promise<WebSearchResult[]> =>
      query === 'What is tea and how is black tea brewed?'
        ? Promise.reject(new Error('quota exceeded'))
        : searchOver(results)(query)

    const report = await runDeepResearch(options({ search }))

    expect(report.usage.sourcesFailed).toBe(1)
    expect(
      report.gaps.some((g) => g.includes('https://gone.example/') && g.includes('HTTP 404')),
    ).toBe(true)
    expect(report.gaps.some((g) => g.includes('quota exceeded'))).toBe(true)
    expect(report.sources.map((s) => s.url)).toEqual(['https://b.example/brew'])
  })

  it('answers with no claims and a gap when no page yields a verifiable passage', async () => {
    const generate = fakeGenerate({ quotes: {} })

    const report = await runDeepResearch(options({ generate }))

    expect(generate.calls).not.toContain('write')
    expect(report.sources).toEqual([])
    expect(report.gaps.join(' ')).toContain('unanswered')
    expect(report.markdown).toContain('## Sources\n\nNone.')
  })

  it('rejects with DeepResearchCancelledError when the caller aborts during a read', async () => {
    const controller = new AbortController()
    const readSource = (): Promise<ResearchPage> => {
      controller.abort()
      return never()
    }

    await expect(
      runDeepResearch(options({ readSource, signal: controller.signal })),
    ).rejects.toBeInstanceOf(DeepResearchCancelledError)
  })

  it('rejects with DeepResearchTimeoutError naming the stage when the time budget runs out', async () => {
    const generate = fakeGenerate({ write: never })

    const outcome = runDeepResearch(options({ generate, budget: { maxDurationMs: 50 } }))

    await expect(outcome).rejects.toBeInstanceOf(DeepResearchTimeoutError)
    await expect(outcome).rejects.toThrow(/while writing the report/)
  })

  it('stops gathering at its share of the time budget and still writes the report', async () => {
    let clock = 0
    const read: string[] = []
    // Each read moves the fake clock 800 ms: past the 700 ms gathering share of a 1000 ms budget.
    const readSource = (url: string): Promise<ResearchPage> => {
      clock += 800
      return readPages(read)(url)
    }

    const report = await runDeepResearch(
      options({ readSource, now: () => clock, budget: { maxDurationMs: 1000 } }),
    )

    expect(read).toEqual(['https://a.example/tea'])
    expect(report.usage.stoppedBy).toContain('time')
    expect(report.sources.map((s) => s.url)).toEqual(['https://a.example/tea'])
  })

  it('refuses an empty question and a bad budget before calling any port', async () => {
    const generate = fakeGenerate()

    await expect(runDeepResearch(options({ question: '  ', generate }))).rejects.toBeInstanceOf(
      DeepResearchConfigError,
    )
    await expect(runDeepResearch(options({ generate, budget: { maxSources: 0 } }))).rejects.toThrow(
      /budget.maxSources must be a positive integer/,
    )
    expect(generate.calls).toEqual([])
  })

  it('rejects with DeepResearchStageError when the plan call fails', async () => {
    const generate = fakeGenerate({ plan: () => Promise.reject(new Error('model down')) })

    await expect(runDeepResearch(options({ generate }))).rejects.toThrow(DeepResearchStageError)
  })

  it('searches the question itself when the plan holds no usable sub-question', async () => {
    const queries: string[] = []
    const generate = fakeGenerate({ plan: () => Promise.resolve({ subQuestions: ['  '] }) })

    await runDeepResearch(options({ generate, search: searchOver(RESULTS, queries) }))

    expect(queries).toEqual(['What is tea and how is black tea brewed?'])
  })
})
