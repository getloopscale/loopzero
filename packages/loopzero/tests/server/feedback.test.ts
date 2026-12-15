import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentFeedback, RunScorer } from '../../src/server/agent/feedback.js'
import {
  createInMemoryFeedbackStore,
  getFeedbackStore,
  setFeedbackStore,
} from '../../src/server/agent/feedback-store.js'
import { feedbackCommand } from '../../src/cli/commands/feedback.js'
import { scoreServedRun } from '../../src/server/agent/score-served-run.js'
import {
  letsOnlyTheAuthorChangeIt,
  listsTheLatestFirst,
  returnsWhatWasPosted,
  servedAgent,
  showsOthersOnlyToWhoMayReadAll,
  TRACE,
} from './feedback-cases.js'

afterEach(() => {
  setFeedbackStore(undefined)
  vi.restoreAllMocks()
})

describe('agent feedback', () => {
  it('feedback posted for a trace is returned when the trace is read', () =>
    returnsWhatWasPosted(createInMemoryFeedbackStore()))
  it('lets only the author change it', () =>
    letsOnlyTheAuthorChangeIt(createInMemoryFeedbackStore()))
  it('shows what others wrote only to who may read all', () =>
    showsOthersOnlyToWhoMayReadAll(createInMemoryFeedbackStore()))
  it('lists the latest first', () => listsTheLatestFirst(createInMemoryFeedbackStore()))

  it('does not exist for an agent that does not declare it', async () => {
    const app = servedAgent({})
    expect(await app.as('ana', 'GET', `?traceId=${TRACE()}`)).toBeNull()
    expect(await app.as('ana', 'POST', '', { traceId: TRACE(), value: 1 })).toBeNull()
  })

  it('answers to the policy of the agent and to the CSRF rule', async () => {
    const app = servedAgent({
      feedback: {},
      policy: ({ subject }: { subject: unknown }) => subject !== null,
    })
    const rating = { traceId: TRACE(), value: 1 }
    expect((await app.as(null, 'POST', '', rating))?.status).toBe(403)
    expect((await app.as(null, 'GET', `?traceId=${rating.traceId}`))?.status).toBe(403)
    expect((await app.as('ana', 'POST', '', rating))?.status).toBe(201)
    const crossOrigin = { origin: 'http://evil.test' }
    expect((await app.as('ana', 'POST', '', rating, crossOrigin))?.body.error.code).toBe(
      'CSRF_FAILED',
    )
  })

  it('refuses a rating it could not read later, naming the field', async () => {
    const app = servedAgent()
    const traceId = TRACE()
    const refused = async (body: unknown): Promise<string | undefined> => {
      const answer = await app.as('ana', 'POST', '', body)
      expect(answer?.status).toBe(400)
      return answer?.body.error.message
    }
    expect(await refused({ value: 1 })).toMatch(/traceId/)
    expect(await refused({ traceId: 'nope', value: 1 })).toMatch(/traceId/)
    expect(await refused({ traceId, value: 5 })).toMatch(/value/)
    expect(await refused({ traceId, value: 1, comment: 'x'.repeat(5000) })).toMatch(/comment/)
    expect((await app.as('ana', 'GET', ''))?.status).toBe(400)
  })

  it('does not let the caller choose the author or pass for a scorer', async () => {
    const answer = await servedAgent().as('ana', 'POST', '', {
      traceId: TRACE(),
      value: 1,
      author: 'bob',
      source: 'scorer',
    })
    expect(answer?.body).toMatchObject({ author: 'ana', source: 'person' })
  })
})

/** The chunks of a run that looks something up and answers. */
async function* answeredRun(): AsyncGenerator<{ type: string } & Record<string, unknown>> {
  yield { type: 'text-delta', id: '1', delta: 'Let me look.' }
  yield { type: 'tool-input-available', toolCallId: 'c1', toolName: 'lookup', input: { q: 'x' } }
  yield { type: 'tool-output-available', toolCallId: 'c1', output: { price: 10 } }
  yield { type: 'text-delta', id: '2', delta: 'It costs ' }
  yield { type: 'text-delta', id: '2', delta: '10.' }
  yield { type: 'finish' }
}

async function* failedRun(): AsyncGenerator<{ type: string }> {
  yield { type: 'error' }
  yield { type: 'finish' }
}

const scorer = (score: RunScorer['score']): RunScorer => ({ name: 'tone', score })

async function runWith(
  feedback: AgentFeedback,
  run: () => AsyncIterable<{ type: string }> = answeredRun,
): Promise<{ traceId: string; types: string[] }> {
  const traceId = TRACE()
  const types: string[] = []
  const served = scoreServedRun(run(), {
    feedback,
    agentName: 'support',
    input: 'how much?',
    traceId,
  })
  for await (const chunk of served) types.push(chunk.type)
  return { traceId, types }
}

const storedFor = (traceId: string) =>
  getFeedbackStore().list({ agentName: 'support', traceId, limit: 10 })

describe('loopzero feedback', () => {
  const asRoot = servedAgent({ feedback: { canReadAll: () => true } })
  /** The running app, as the command reaches it. */
  const app: typeof fetch = async (input) => {
    const answer = await asRoot.as('root', 'GET', new URL(String(input)).search)
    return Response.json(answer?.body, { status: answer?.status })
  }

  it('lists the feedback of a running app, one line each', async () => {
    const traceId = TRACE()
    await asRoot.as('ana', 'POST', '', { traceId, value: 0, comment: 'wrong\nprice' })
    const options = { agent: 'support', url: 'http://app.test' }
    const [line] = await feedbackCommand({ ...options, trace: traceId }, app)
    expect(line).toMatch(new RegExp(`${traceId}  rating 0  ana  wrong price$`))
    const [json] = await feedbackCommand({ ...options, json: true }, app)
    expect(JSON.parse(json)).toMatchObject([{ traceId, comment: 'wrong\nprice' }])
    expect(await feedbackCommand({ ...options, trace: TRACE() }, app)).toEqual(['No feedback.'])
  })

  it('sends the headers it was given, and says why the app refused', async () => {
    const request = vi.fn((_url: unknown, _init?: RequestInit) =>
      Promise.resolve(Response.json({}, { status: 404 })),
    )
    const command = feedbackCommand(
      { agent: 'support', url: 'http://app.test', header: 'Authorization: Basic eDp5' },
      request as typeof fetch,
    )
    await expect(command).rejects.toThrow(/export const feedback/)
    expect(request.mock.calls[0]?.[1]).toEqual({ headers: { Authorization: 'Basic eDp5' } })
  })
})

describe('scorers on served runs', () => {
  it('never runs at sample rate 0, and runs on every run at 1', async () => {
    const never = vi.fn(() => ({ score: 1 }))
    const always = vi.fn(() => ({ score: 1 }))
    for (let i = 0; i < 25; i += 1) {
      await runWith({
        scorers: [
          { scorer: scorer(never), sampleRate: 0 },
          { scorer: scorer(always), sampleRate: 1 },
        ],
      })
    }
    await vi.waitFor(() => {
      expect(always).toHaveBeenCalledTimes(25)
    })
    expect(never).not.toHaveBeenCalled()
  })

  it('reads the finished run, and stores the score next to what people said', async () => {
    const score = vi.fn((_output: string, _expected: unknown, _context: unknown) => ({
      score: 0.4,
      reason: 'curt',
    }))
    const { traceId, types } = await runWith({
      scorers: [{ scorer: scorer(score), sampleRate: 1 }],
    })
    expect(types.at(-1)).toBe('finish')
    await vi.waitFor(async () => {
      expect(await storedFor(traceId)).toMatchObject([
        { name: 'tone', value: 0.4, comment: 'curt', source: 'scorer', author: null },
      ])
    })
    expect(score).toHaveBeenCalledWith('It costs 10.', undefined, {
      input: 'how much?',
      conversation: [
        { role: 'user', text: 'how much?' },
        { role: 'assistant', text: 'It costs 10.' },
      ],
      toolCalls: [{ name: 'lookup', input: { q: 'x' }, output: '{"price":10}', isError: false }],
    })
  })

  it('does not show a score to a person who may not read all', async () => {
    const declared: AgentFeedback = {
      scorers: [{ scorer: scorer(() => ({ score: 1 })), sampleRate: 1 }],
    }
    const { traceId } = await runWith(declared)
    await vi.waitFor(async () => {
      expect(await storedFor(traceId)).toHaveLength(1)
    })
    const read = await servedAgent({ feedback: declared }).as(null, 'GET', `?traceId=${traceId}`)
    expect(read?.body.feedback).toEqual([])
  })

  it('leaves the run alone when a scorer throws, and scores no failed run', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const throwing = scorer(() => Promise.reject(new Error('no credit')))
    const { traceId, types } = await runWith({ scorers: [{ scorer: throwing, sampleRate: 1 }] })
    expect(types).toContain('finish')
    await vi.waitFor(() => {
      expect(logged.mock.calls.flat().join(' ')).toContain('no credit')
    })
    expect(await storedFor(traceId)).toEqual([])

    const score = vi.fn(() => ({ score: 1 }))
    await runWith({ scorers: [{ scorer: scorer(score), sampleRate: 1 }] }, failedRun)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(score).not.toHaveBeenCalled()
  })

  it('refuses a sample rate that is not between 0 and 1', async () => {
    const app = servedAgent({
      feedback: { scorers: [{ scorer: scorer(() => ({ score: 1 })), sampleRate: 50 }] },
    })
    await expect(app.as('ana', 'GET', `?traceId=${TRACE()}`)).rejects.toThrow(/sampleRate/)
  })
})
