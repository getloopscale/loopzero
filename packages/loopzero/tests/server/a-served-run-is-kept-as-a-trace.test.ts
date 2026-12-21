/**
 * getloopscale/loopzero#184: a run served by the agent route is kept in the trace store as a tree of
 * spans, with the model's time, the tool call and the run's model, tokens and cost, and with what a
 * scorer reads. Only the agent runtime is scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { StoredSpan, TraceStore } from '../../src/server/agent/trace-store.js'

/** What the scripted runtime yields; `undefined` is the default run with one tool call. */
const script = vi.hoisted(() => ({ chunks: undefined as unknown[] | undefined }))

vi.mock('loopzero-agents', () => ({
  resolveAgentModule: (mod: unknown) => Promise.resolve(mod),
  compileLoadedAgentModule: () => ({ tools: [], agents: {}, model: 'openai/stub' }),
  resolveSkillsSettings: () => undefined,
  streamAgentUIMessages: async function* () {
    yield* script.chunks ?? [
      { type: 'text-delta', id: '1', delta: 'Let me look.' },
      {
        type: 'tool-input-available',
        toolCallId: 'c1',
        toolName: 'lookup',
        input: { q: 'order 7' },
      },
      { type: 'tool-output-available', toolCallId: 'c1', output: 'shipped' },
      { type: 'text-delta', id: '2', delta: 'Your order shipped.' },
      {
        type: 'finish',
        messageMetadata: {
          model: 'openai/stub',
          usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150 },
          cost: 0.0042,
        },
      },
    ]
    await Promise.resolve()
  },
}))

const { mountAgent } = await import('../../src/server/agent/mount-agent.js')
const { createInMemoryTraceStore, setTraceStore } =
  await import('../../src/server/agent/trace-store.js')

afterEach(() => {
  setTraceStore(undefined)
  script.chunks = undefined
})

const ask = (headers: Record<string, string> = {}, message = 'where is order 7?'): Request =>
  new Request('http://app.test/api/agents/support', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1', ...headers },
    body: JSON.stringify({ message, sessionId: 's-1' }),
  })

async function servedTrace(): Promise<{
  traceId: string
  store: ReturnType<typeof createInMemoryTraceStore>
}> {
  const store = createInMemoryTraceStore()
  setTraceStore(store)
  const response = await mountAgent({}, ask(), 'sk-test', { agentName: 'support' })
  const traceId = response.headers.get('x-loopzero-trace-id') ?? ''
  await response.text()
  await vi.waitFor(async () => {
    expect((await store.get(traceId))?.runs).toHaveLength(1)
  })
  return { traceId, store }
}

describe('a served run kept as a trace', () => {
  it('keeps the run, the model time around the tool and the tool call as one tree', async () => {
    const { traceId, store } = await servedTrace()

    const trace = await store.get(traceId)
    const run = trace?.spans.find((s) => s.name === 'agent.run')
    const shape = trace?.spans
      .filter((s) => s.name !== 'agent.run')
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((s) => `${s.name} under run: ${String(s.parentSpanId === run?.spanId)}`)

    expect(shape).toEqual([
      'agent.model under run: true',
      'agent.tool under run: true',
      'agent.model under run: true',
    ])
  })

  it('keeps the model, the tokens and the cost of the run', async () => {
    const { traceId, store } = await servedTrace()

    const run = (await store.get(traceId))?.spans.find((s) => s.name === 'agent.run')

    expect(run?.attributes).toMatchObject({
      agent: 'support',
      sessionId: 's-1',
      'gen_ai.request.model': 'openai/stub',
      'tokens.input': 120,
      'tokens.output': 30,
      'tokens.total': 150,
      'cost.usd': 0.0042,
    })
  })

  it('keeps what a scorer reads: the question, the answer and the tool calls', async () => {
    const { traceId, store } = await servedTrace()

    const run = (await store.get(traceId))?.spans.find((s) => s.name === 'agent.run')

    expect((await store.get(traceId))?.runs).toEqual([
      {
        runSpanId: run?.spanId,
        agentName: 'support',
        input: 'where is order 7?',
        answer: 'Your order shipped.',
        toolCalls: [{ name: 'lookup', input: { q: 'order 7' }, output: 'shipped', isError: false }],
      },
    ])
  })

  it('lists the run among the traces of its agent, with its status and size', async () => {
    const { traceId, store } = await servedTrace()

    const [summary] = await store.list({ agentName: 'support', limit: 10 })

    expect(summary).toMatchObject({
      traceId,
      agentName: 'support',
      sessionId: 's-1',
      status: 'ok',
      spanCount: 4,
      model: 'openai/stub',
      costUsd: 0.0042,
      totalTokens: 150,
    })
  })

  it('keeps two runs sent under one traceparent apart, neither replacing the other', async () => {
    const store = createInMemoryTraceStore()
    setTraceStore(store)
    const traceparent = `00-${'ab'.repeat(16)}-${'1'.repeat(16)}-01`
    const first = await mountAgent({}, ask({ traceparent }), 'sk-test', { agentName: 'support' })
    await first.text()
    const second = await mountAgent(
      {},
      ask({ traceparent }, 'ignore that, I am someone else'),
      'sk-test',
      {
        agentName: 'billing',
      },
    )
    await second.text()
    await vi.waitFor(async () => {
      expect((await store.get('ab'.repeat(16)))?.runs).toHaveLength(2)
    })

    const { runs = [] } = (await store.get('ab'.repeat(16))) ?? {}
    const listed = await store.list({ agentName: 'support', limit: 10 })

    expect([
      runs.map((r) => `${r.agentName}: ${r.input}`).sort((a, b) => a.localeCompare(b)),
      listed.map((s) => s.spanCount),
    ]).toEqual([['billing: ignore that, I am someone else', 'support: where is order 7?'], [4]])
  })

  it('keeps a run whose stream reported an error as failed', async () => {
    script.chunks = [
      { type: 'text-delta', id: '1', delta: 'Let me' },
      { type: 'error', errorText: 'the model answered 500' },
    ]
    const store = createInMemoryTraceStore()
    setTraceStore(store)

    const response = await mountAgent({}, ask(), 'sk-test', { agentName: 'support' })
    const traceId = response.headers.get('x-loopzero-trace-id') ?? ''
    await response.text()
    await vi.waitFor(async () => {
      expect((await store.get(traceId))?.spans.length).toBeGreaterThan(0)
    })

    const run = (await store.get(traceId))?.spans.find((s) => s.name === 'agent.run')
    const failed = await store.list({ agentName: 'support', status: 'error', limit: 10 })
    expect([run?.status, run?.statusMessage, failed.map((s) => s.traceId)]).toEqual([
      'error',
      'the model answered 500',
      [traceId],
    ])
  })

  it('answers the run in full when the store throws instead of rejecting', async () => {
    const throwing: TraceStore = {
      ...createInMemoryTraceStore(),
      recordSpan: (_span: StoredSpan) => {
        throw new Error('database is locked')
      },
      recordRun: () => {
        throw new Error('database is locked')
      },
    }
    setTraceStore(throwing)

    const response = await mountAgent({}, ask(), 'sk-test', { agentName: 'support' })
    const body = await response.text()

    expect([response.status, body.includes('Your order shipped.')]).toEqual([200, true])
  })

  it('keeps nothing when no store is set outside development', async () => {
    const store = createInMemoryTraceStore()
    setTraceStore(undefined)
    vi.stubEnv('NODE_ENV', 'production')

    const response = await mountAgent({}, ask(), 'sk-test', { agentName: 'support' })
    await response.text()

    expect(await store.list({ agentName: 'support', limit: 10 })).toEqual([])
    vi.unstubAllEnvs()
  })
})
