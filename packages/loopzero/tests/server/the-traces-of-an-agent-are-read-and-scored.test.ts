/**
 * getloopscale/loopzero#184: the routes that read the stored traces of an agent and score one, and
 * `loopzero traces`, which reads them from a running app. Served the way dev and production serve
 * them, over a store seeded with one run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { tracesCommand } from '../../src/cli/commands/traces.js'
import { getFeedbackStore, setFeedbackStore } from '../../src/server/agent/feedback-store.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../src/server/agent/serve-aux-routes.js'
import {
  createInMemoryTraceStore,
  setTraceStore,
  type StoredSpan,
} from '../../src/server/agent/trace-store.js'

const TRACE = 'a'.repeat(32)
const RUN = '1'.repeat(16)

const greets = {
  name: 'greets',
  score: (answer: string) => ({
    score: Number(answer.startsWith('Your order')),
    reason: 'checked',
  }),
}
const withFeedback = {
  feedback: {
    canReadAll: (subject: { id: string }) => subject.id === 'lead',
    scorers: [{ scorer: greets, sampleRate: 0 }],
  },
}

function span(name: string, spanId: string, offset: number, parentSpanId?: string): StoredSpan {
  const at = Date.now() - 10_000
  return {
    traceId: TRACE,
    spanId,
    ...(parentSpanId === undefined ? {} : { parentSpanId }),
    name,
    startedAt: at + offset,
    endedAt: at + offset + 100,
    status: 'ok',
    attributes:
      name === 'agent.run'
        ? {
            agent: 'support',
            sessionId: 's-1',
            'gen_ai.request.model': 'openai/stub',
            'cost.usd': 0.0042,
            'tokens.total': 150,
          }
        : { agent: 'support', ...(name === 'agent.tool' ? { tool: 'lookup' } : {}) },
  }
}

beforeEach(async () => {
  const store = createInMemoryTraceStore()
  await store.recordSpan({ ...span('agent.run', RUN, 0), endedAt: Date.now() - 9000 })
  await store.recordSpan(span('agent.model', '2'.repeat(16), 10, RUN))
  await store.recordSpan(span('agent.tool', '3'.repeat(16), 200, RUN))
  await store.recordSpan(span('agent.model', '4'.repeat(16), 400, RUN))
  // Another agent's run under the same trace, as a shared traceparent produces.
  await store.recordSpan({
    ...span('agent.run', '5'.repeat(16), 600),
    attributes: { agent: 'billing', sessionId: 's-9' },
  })
  await store.recordRun(TRACE, {
    runSpanId: '5'.repeat(16),
    agentName: 'billing',
    input: 'not yours',
    answer: 'Your order shipped too.',
    toolCalls: [],
  })
  await store.recordRun(TRACE, {
    runSpanId: RUN,
    agentName: 'support',
    input: 'where is order 7?',
    answer: 'Your order shipped.',
    toolCalls: [{ name: 'lookup', input: { q: 'order 7' }, output: 'shipped', isError: false }],
  })
  setTraceStore(store)
})

afterEach(() => {
  setTraceStore(undefined)
  setFeedbackStore(undefined)
})

/** The app, reached over `fetch`: `x-test-user` names the caller. */
function app(mod: Record<string, unknown> = withFeedback): typeof fetch {
  return async (input, init) => {
    const request = new Request(input as string | URL, init)
    const caller = request.headers.get('x-test-user')
    const deps = {
      agents: [{ name: 'support', filePath: '/a.ts', agentPath: '/api/agents/support' }],
      loadModule: () => Promise.resolve(mod),
      baseUrl: 'http://app.test',
      resolveSubject: () => (caller === null ? null : { id: caller }),
    }
    const route = await matchAgentAuxRoute(request.method, new URL(request.url).pathname, deps)
    return route === null
      ? new Response(null, { status: 404 })
      : serveMatchedAuxRoute(route, request, deps)
  }
}

const call = (caller: string | null, method: string, path: string, mod?: Record<string, unknown>) =>
  app(mod)(`http://app.test/api/agents/support${path}`, {
    method,
    headers: { 'x-loopzero-action': '1', ...(caller === null ? {} : { 'x-test-user': caller }) },
  })

describe('the trace routes of an agent', () => {
  it('list the stored runs for a caller that feedback.canReadAll accepts', async () => {
    const res = await call('lead', 'GET', '/traces?limit=5')
    const body = (await res.json()) as { traces: { traceId: string; spanCount: number }[] }

    expect([res.status, body.traces.map((t) => `${t.traceId} ${t.spanCount}`)]).toEqual([
      200,
      [`${TRACE} 4`],
    ])
  })

  it.each([
    ['another caller', 'agent'],
    ['an anonymous caller', null],
  ])('refuse %s with 403', async (_name, caller) => {
    const res = await call(caller, 'GET', '/traces')

    expect(res.status).toBe(403)
  })

  it('do not exist for an agent that declares no feedback', async () => {
    const res = await call('lead', 'GET', '/traces', {})

    expect(res.status).toBe(404)
  })

  it('open one trace as its spans and the run a scorer reads', async () => {
    const res = await call('lead', 'GET', `/traces/${TRACE}`)
    const body = (await res.json()) as { spans: StoredSpan[]; runs: { answer: string }[] }

    // Only this agent's run: the billing run under the same trace stays out.
    expect([res.status, body.spans.length, body.runs.map((r) => r.answer)]).toEqual([
      200,
      4,
      ['Your order shipped.'],
    ])
  })

  it('answer 404 for a trace that is not stored', async () => {
    const res = await call('lead', 'GET', `/traces/${'b'.repeat(32)}`)

    expect(res.status).toBe(404)
  })

  it('score a stored run with the agent scorers and keep the score under its trace', async () => {
    const res = await call('lead', 'POST', `/traces/${TRACE}/score`)

    expect(res.status).toBe(200)
    expect(
      await getFeedbackStore().list({ agentName: 'support', traceId: TRACE, limit: 5 }),
    ).toMatchObject([
      { name: 'greets', value: 1, comment: 'checked', source: 'scorer', traceId: TRACE },
    ])
  })

  it('refuse to score for a caller that feedback.canReadAll does not accept', async () => {
    const res = await call('agent', 'POST', `/traces/${TRACE}/score`)

    expect([res.status, await getFeedbackStore().list({ agentName: 'support', limit: 5 })]).toEqual(
      [403, []],
    )
  })
})

describe('loopzero traces', () => {
  const options = { agent: 'support', url: 'http://app.test', header: 'x-test-user: lead' }

  it('lists the runs of an agent, one line each', async () => {
    const lines = await tracesCommand({ ...options, action: 'list' }, app())

    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(TRACE)
    expect(lines[0]).toContain('ok')
    expect(lines[0]).toContain('4 spans')
  })

  it('shows one run as a tree, the model and tool spans under the run', async () => {
    const lines = await tracesCommand({ ...options, action: 'show', trace: TRACE }, app())
    const names = lines
      .map((line) => /^(\s*)(agent\.\w+)/.exec(line)?.slice(1).join(''))
      .filter(Boolean)

    expect(names).toEqual(['agent.run', '  agent.model', '  agent.tool', '  agent.model'])
  })

  it('says what is missing when the caller may not read the traces', async () => {
    await expect(
      tracesCommand({ ...options, header: 'x-test-user: agent', action: 'list' }, app()),
    ).rejects.toThrow(/403.*canReadAll/s)
  })
})
