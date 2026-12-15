/**
 * A run served by the two routes that start one, up to the score in the store and the span in the
 * exporter. Only the agent runtime is scripted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import type {
  SpanAttributes,
  SpanContextInput,
  SpanHandle,
} from '../../src/server/observability/adapters/types.js'

vi.mock('loopzero-agents', () => ({
  resolveAgentModule: (mod: unknown) => Promise.resolve(mod),
  compileLoadedAgentModule: () => ({ tools: [], agents: {}, model: 'anthropic/claude-sonnet-4-6' }),
  resolveSkillsSettings: () => undefined,
  streamAgentUIMessages: async function* () {
    yield* [{ type: 'text-delta', id: '1', delta: 'hello' }, { type: 'finish' }]
    await Promise.resolve()
  },
}))

const { mountAgent } = await import('../../src/server/agent/mount-agent.js')
const { handleThreadMessage } = await import('../../src/server/agent/handle-thread-routes.js')
const { getFeedbackStore, setFeedbackStore } =
  await import('../../src/server/agent/feedback-store.js')
const { createObservabilityPluginFromConfig, _resetObservabilityAdapter } =
  await import('../../src/server/observability-bootstrap.js')
const { defineObservabilityAdapter } =
  await import('../../src/server/observability/define-adapter.js')

afterEach(() => {
  setFeedbackStore(undefined)
  _resetObservabilityAdapter()
})

const mod = {
  feedback: {
    scorers: [
      {
        scorer: { name: 'greets', score: (out: string) => ({ score: Number(out === 'hello') }) },
        sampleRate: 1,
      },
    ],
  },
}

const ask = (): Request =>
  new Request('http://app.test/api/agents/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-loopzero-action': '1' },
    body: JSON.stringify({ message: 'hi' }),
  })

async function expectScored(response: Response): Promise<string> {
  const traceId = response.headers.get('x-loopzero-trace-id') ?? ''
  expect(traceId).toMatch(/^[0-9a-f]{32}$/)
  await response.text()
  await vi.waitFor(async () => {
    expect(await getFeedbackStore().list({ agentName: 'chat', traceId, limit: 9 })).toMatchObject([
      { name: 'greets', value: 1, source: 'scorer' },
    ])
  })
  return traceId
}

describe('feedback on a mounted run', () => {
  it('scores a run of the agent route, under the trace the response names', async () => {
    const spans: { name: string; attributes?: SpanAttributes; context?: SpanContextInput }[] = []
    const span: SpanHandle = {
      setAttribute: () => undefined,
      setStatus: () => undefined,
      end: () => undefined,
    }
    const provider = defineObservabilityAdapter({
      name: 'probe',
      startSpan: (name, attributes, context) => {
        spans.push({ name, attributes, context })
        return span
      },
      counter: () => undefined,
      histogram: () => undefined,
      log: () => undefined,
      flush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    })
    createObservabilityPluginFromConfig({ provider }, {})
    const traceId = await expectScored(await mountAgent(mod, ask(), 'key', { agentName: 'chat' }))
    expect(spans.find((s) => s.name === 'agent.feedback')).toMatchObject({
      attributes: { 'gen_ai.evaluation.name': 'greets', 'gen_ai.evaluation.score.value': 1 },
      context: { traceId },
    })
    expect(spans.find((s) => s.name === 'agent.run')?.context?.traceId).toBe(traceId)
  })

  it('scores a run started by a message on a thread', async () => {
    const response = await handleThreadMessage({
      mod,
      apiKey: 'key',
      sessionId: 'thread-1',
      request: ask(),
      source: 'agent "chat"',
      agentName: 'chat',
    })
    await expectScored(response)
  })
})
