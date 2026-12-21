/**
 * getloopscale/loopzero#184: a run served by the agent route is kept in the trace store as a tree of
 * spans, with the model's time, the tool call and the run's model, tokens and cost, and with what a
 * scorer reads. Only the agent runtime is scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('loopzero-agents', () => ({
  resolveAgentModule: (mod: unknown) => Promise.resolve(mod),
  compileLoadedAgentModule: () => ({ tools: [], agents: {}, model: 'openai/stub' }),
  resolveSkillsSettings: () => undefined,
  streamAgentUIMessages: async function* () {
    yield* [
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
})

const ask = (): Request =>
  new Request('http://app.test/api/agents/support', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1' },
    body: JSON.stringify({ message: 'where is order 7?', sessionId: 's-1' }),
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
    expect((await store.get(traceId))?.run).toBeDefined()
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

    expect((await store.get(traceId))?.run).toEqual({
      agentName: 'support',
      input: 'where is order 7?',
      answer: 'Your order shipped.',
      toolCalls: [{ name: 'lookup', input: { q: 'order 7' }, output: 'shipped', isError: false }],
    })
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
