import 'reflect-metadata'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { SubagentAgentDefinition } from '../../src/bridge/define-agent.js'

/**
 * `.subagents(map, { exclusive: true })` declares the map the whole set of subagents
 * (getloopscale/loopzero#159). The bridge then sends `local.subagentSources: []`, so the SDK reads
 * no `agents/*.md` and a role the app refused cannot come back from disk. Without the option the
 * SDK keeps discovering from `settingSources`, as before.
 */
const h = vi.hoisted(() => ({ created: [] as Record<string, unknown>[] }))

vi.mock('loopzero-sdk', () => ({
  Tool: { create: (spec: unknown) => spec },
  Agent: {
    getOrCreate: vi.fn(async (id: string, opts: Record<string, unknown>) => {
      h.created.push(opts)
      return {
        agentId: id,
        send: async () => ({
          events: async function* () {
            yield { kind: 'message', message: { type: 'status', status: 'FINISHED' } }
          },
          wait: async () => ({}),
        }),
        dispose: async () => {},
      }
    }),
  },
}))

const { AgentBuilder } = await import('../../src/bridge/agent-builder.js')
const { createSdkAgentStream } = await import('../../src/bridge/sdk-adapter.js')
const { compileAgentDefinition } = await import('../../src/bridge/define-agent.js')

const ROLES: Record<string, SubagentAgentDefinition> = {
  planner: { description: 'plans', prompt: 'You plan.' },
}

let session = 0

/** Declares `roles` through `.subagents()`, runs one turn, and returns the options handed to the SDK. */
async function createOptions(
  roles: Record<string, SubagentAgentDefinition>,
  options?: { readonly exclusive?: boolean },
): Promise<Record<string, unknown>> {
  h.created.length = 0
  const def = AgentBuilder.create().model('openai/gpt-5.4').subagents(roles, options).build()
  const stream = createSdkAgentStream(
    compileAgentDefinition(def),
    [],
    'test-key',
  )('go', `s-${++session}`)
  for await (const event of stream) expect(event).toBeDefined()
  const opts = h.created[0]
  if (opts === undefined) throw new Error('Agent.getOrCreate was never called')
  return opts
}

const local = (opts: Record<string, unknown>) => opts.local as Record<string, unknown> | undefined

describe('exclusive subagents', () => {
  beforeEach(() => {
    h.created.length = 0
  })

  it('tell the SDK to read no role files', async () => {
    const opts = await createOptions(ROLES, { exclusive: true })

    expect(local(opts)?.subagentSources).toEqual([])
    expect(Object.keys(opts.agents as object)).toEqual(['planner'])
  })

  it('still keep the SDK off disk when the app declares no role at all', async () => {
    const opts = await createOptions({}, { exclusive: true })

    expect(local(opts)?.subagentSources).toEqual([])
  })

  it('leave discovery to the SDK when not exclusive', async () => {
    const opts = await createOptions(ROLES)

    expect(local(opts)?.subagentSources).toBeUndefined()
  })
})
