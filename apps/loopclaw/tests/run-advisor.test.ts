/** OC-123: LOOPCLAW_ADVISOR=on gives every agent the `/control` factory builds the framework advisor. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import type { AdvisorModel, AdvisorReview } from 'loopzero-agents/advisor'
import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions, type LoopClawAgentOptions } from '../src/agent/create-agent.js'
import { describeReview, runAdvisorFor } from '../src/agent/run-advisor.js'
import { createAgentFactory } from '../src/control-plane/agent-factory.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import type { TurnAgent } from '../src/control-plane/turn.js'
import { startModelStub } from './model-stub.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function recording(): { create: (options: LoopClawAgentOptions) => Promise<TurnAgent>; seen: LoopClawAgentOptions[] } {
  const seen: LoopClawAgentOptions[] = []
  return { seen, create: async (options) => (seen.push(options), {} as TurnAgent) }
}

const noReview: AdvisorModel = async () => ({ text: 'NO_CHANGE' })

describe('run advisor', () => {
  it('is off unless LOOPCLAW_ADVISOR=on: the factory adds no advisor plugin', async () => {
    const { create, seen } = recording()
    await createAgentFactory({ LOOPCLAW_MODEL: 'm', OPENROUTER_API_KEY: 'k' }, create)()
    expect((seen[0]?.plugins ?? []).map((plugin) => plugin.name)).not.toContain('loopzero-advisor')
  })

  it('with LOOPCLAW_ADVISOR=on every agent the factory builds gets its own advisor', async () => {
    const { create, seen } = recording()
    const factory = createAgentFactory({ LOOPCLAW_MODEL: 'm', OPENROUTER_API_KEY: 'k', LOOPCLAW_ADVISOR: 'on' }, create)
    await factory()
    await factory()
    const advisors = seen.map((options) => options.plugins?.find((plugin) => plugin.name === 'loopzero-advisor'))
    expect(advisors[0]).toBeDefined()
    expect(advisors[1]).toBeDefined()
    expect(advisors[0]).not.toBe(advisors[1])
  })

  it('refuses a value other than on or off when the factory is made', () => {
    expect(() => createAgentFactory({ LOOPCLAW_MODEL: 'm', OPENROUTER_API_KEY: 'k', LOOPCLAW_ADVISOR: 'yes' }, recording().create)).toThrow(LoopClawConfigError)
    expect(() => runAdvisorFor({ LOOPCLAW_ADVISOR: 'yes' }, noReview)).toThrow(/LOOPCLAW_ADVISOR must be "on" or "off"/)
  })

  it('a review line names the trigger, the outcome, the tokens and the cost, never the request', () => {
    const review: AdvisorReview = {
      agentId: 'a',
      runId: 'r1',
      trigger: 'repeated_failure',
      outcome: 'correction',
      correction: 'secret plan',
      delivered: true,
      reviewsInRun: 1,
      durationMs: 812,
      usage: { inputTokens: 1500, outputTokens: 20, cacheReadTokens: 1200, totalTokens: 1520 },
      cost: { amountUsd: 0.0012, status: 'estimated', currency: 'USD', source: 'litellm_snapshot', pricingVersion: 'v' },
    }
    expect(describeReview(review)).toBe(
      'advisor: run r1 repeated_failure -> correction: delivered (review 1, 812 ms, tokens in 1500 (cache read 1200) out 20, cost ~$0.0012)',
    )
    expect(describeReview({ ...review, usage: undefined, cost: undefined, outcome: 'failed', error: 'timeout' })).toContain('-> failed: timeout')
  })

  it('in a real run on LoopClaw options, a call failing twice is corrected and the review is logged', async () => {
    // Arrange: the model asks for the same failing tool twice, then answers.
    const call = { name: 'lookup', args: { key: 'missing' } }
    const stub = await startModelStub([{ toolCalls: [call] }, { toolCalls: [call] }, { text: 'done' }])
    cleanups.push(stub.close)
    const dir = mkdtempSync(join(tmpdir(), 'run-advisor-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const lookup: CustomTool = {
      name: 'lookup',
      description: 'Look a key up',
      inputSchema: { type: 'object', properties: { key: { type: 'string' } } },
      handler: async () => {
        throw new Error('no such key')
      },
    }
    const lines: string[] = []
    const withAdvisor = runAdvisorFor(
      { LOOPCLAW_ADVISOR: 'on' },
      async () => ({ text: 'CORRECTION: The key does not exist; ask the person which key they meant.' }),
      (line) => lines.push(line),
    )
    const base = loopClawAgentOptions({ model: { id: 'stub/m', url: stub.url }, apiKey: 'sk-or-0123456789abcdef' })
    const options = withAdvisor({
      ...base,
      tools: [...(base.tools ?? []), lookup],
      local: { ...base.local, cwd: dir, sessionDir: join(dir, 'sessions') },
    })
    const agent = await createLoopClawAgent(options)
    cleanups.push(async () => (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.())

    // Act
    const outcome = await (await agent.send('what is the value of missing?')).wait()

    // Assert
    expect(outcome.status).toBe('finished')
    const third = JSON.stringify(stub.requests[2]?.messages)
    expect(third).toContain('[advisor]')
    expect(third).toContain('ask the person which key they meant')
    expect(lines).toEqual([expect.stringMatching(/^advisor: run \S+ repeated_failure -> correction: delivered \(review 1, \d+ ms, tokens n\/a, cost n\/a\)$/)])
  }, 30_000)
})
