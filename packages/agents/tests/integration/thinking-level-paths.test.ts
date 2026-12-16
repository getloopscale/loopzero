/**
 * getloopscale/loopzero#21 — a declared `thinking` level reaches `Agent.getOrCreate` as the one
 * `thinking` entry of `model.params`, on the streaming path (`createSdkAgentStream`) and on the
 * per-session path (`toAgentFactory`), and never as a `thinking` create option the SDK does not read.
 * `thinking-reaches-the-provider.test.ts` proves the same entry reaches the provider request.
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApprovalPosture } from '../../src/bridge/approval-posture.js'

const h = vi.hoisted(() => ({ create: undefined as Record<string, unknown> | undefined }))

vi.mock('loopzero-sdk', () => ({
  Tool: { create: (spec: unknown) => spec },
  Agent: {
    getOrCreate: vi.fn(async (id: string, opts: Record<string, unknown>) => {
      h.create = opts
      return {
        agentId: id,
        send: async () => ({
          events: async function* () {
            yield { kind: 'message', message: { type: 'status', status: 'FINISHED' } }
          },
          stream: async function* () {
            yield { type: 'status', status: 'FINISHED' }
          },
          wait: async () => ({}),
        }),
        dispose: async () => {},
      }
    }),
  },
}))

const { createSdkAgentStream } = await import('../../src/bridge/sdk-adapter.js')
const { toAgentFactory } = await import('../../src/bridge/agent-factory.js')
const { AgentBuilder } = await import('../../src/bridge/agent-builder.js')
const { compileAgentDefinition } = await import('../../src/bridge/define-agent.js')

const NO_GATE: ApprovalPosture = {
  kind: 'auto-reject',
  reason: 'thinking-level tests exercise the model selection, never tool approval',
}

// A builder that already has its model, so `.build()` type-checks after `configure` returns it.
const modelled = () => AgentBuilder.create().model('m')
type Builder = ReturnType<typeof modelled>

async function streamingCreateOptions(
  configure: (builder: Builder) => Builder,
): Promise<Record<string, unknown>> {
  const compiled = compileAgentDefinition(configure(modelled()).build())
  for await (const _event of createSdkAgentStream(
    compiled,
    compiled.tools,
    'test-key',
  )('go', 'sess-stream')) {
    // drain
  }
  if (h.create === undefined) throw new Error('Agent.getOrCreate was not called')
  return h.create
}

async function perSessionCreateOptions(
  configure: (builder: Builder) => Builder,
): Promise<Record<string, unknown>> {
  await toAgentFactory(configure(modelled()).build(), {
    apiKey: 'test-key',
    approvals: NO_GATE,
  })('sess-acp')
  if (h.create === undefined) throw new Error('Agent.getOrCreate was not called')
  return h.create
}

describe('a declared thinking level', () => {
  beforeEach(() => {
    h.create = undefined
  })

  it('reaches model.params on the streaming path', async () => {
    const options = await streamingCreateOptions((builder) => builder.thinking('high'))
    expect(options.model).toEqual({ id: 'm', params: [{ id: 'thinking', value: 'high' }] })
  })

  it('reaches model.params on the per-session path', async () => {
    const options = await perSessionCreateOptions((builder) => builder.thinking('high'))
    expect(options.model).toEqual({ id: 'm', params: [{ id: 'thinking', value: 'high' }] })
  })

  it('is never handed to the SDK as a thinking create option', async () => {
    const options = await streamingCreateOptions((builder) => builder.thinking('high'))
    expect(options).not.toHaveProperty('thinking')
  })

  it("sends no effort for 'off'", async () => {
    const options = await streamingCreateOptions((builder) => builder.thinking('off'))
    expect(options.model).toEqual({ id: 'm' })
  })

  it("sends no effort for 'off' on the per-session path", async () => {
    const options = await perSessionCreateOptions((builder) => builder.thinking('off'))
    expect(options.model).toEqual({ id: 'm' })
  })

  it('sends one param when it agrees with reasoningEffort', async () => {
    const options = await streamingCreateOptions((builder) =>
      builder.thinking('high').reasoningEffort('high'),
    )
    expect(options.model).toEqual({ id: 'm', params: [{ id: 'thinking', value: 'high' }] })
  })

  it('yields to a per-run reasoningEffort override, as the compiled effort does', async () => {
    const compiled = compileAgentDefinition(
      AgentBuilder.create().model('m').thinking('high').build(),
    )
    for await (const _event of createSdkAgentStream(compiled, compiled.tools, 'test-key', {
      reasoningEffort: 'low',
    })('go', 'sess-override')) {
      // drain
    }
    expect(h.create?.model).toEqual({ id: 'm', params: [{ id: 'thinking', value: 'low' }] })
  })
})
