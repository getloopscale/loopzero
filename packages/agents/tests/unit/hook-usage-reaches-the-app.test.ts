import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent, type PostAssistantReplyContext, type SessionLifecycleContext } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AgentBuilder } from '../../src/bridge/agent-builder.js'
import { compileAgentDefinition } from '../../src/bridge/define-agent.js'
import { usageFromRun } from '../../src/usage/usage-from-run.js'

/**
 * getloopscale/loopzero#25: a run the framework starts for an agent file reached app code only
 * through hooks, and no hook carried the run's usage, so an app could not record what its own chat
 * cost. Since `loopzero-sdk` 0.4.0, `post_assistant_reply` and `on_session_end` carry `usage` and
 * `cost`. This runs the hooks an agent declares the way the framework does (compiled into the plugin
 * that reaches `Agent.create`) and records the usage with `usageFromRun`, the one line an app writes.
 */
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hook-usage-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('the usage of a run, read from the hooks an agent declares', () => {
  it('reaches post_assistant_reply and on_session_end in the shape usageFromRun reads', async () => {
    const replies: PostAssistantReplyContext[] = []
    const ends: SessionLifecycleContext[] = []
    const definition = AgentBuilder.create()
      .input(z.object({ m: z.string() }))
      .model('x')
      .hooks({
        post_assistant_reply: (ctx: PostAssistantReplyContext) => {
          replies.push(ctx)
        },
        on_session_end: (ctx: SessionLifecycleContext) => {
          ends.push(ctx)
        },
      })
      .build()
    const { plugins } = compileAgentDefinition(definition as never) as unknown as {
      plugins: Parameters<typeof Agent.create>[0]['plugins']
    }

    const server = await startScriptedModelServer({ steps: [{ text: 'hi' }] })
    const agent = await Agent.create({
      apiKey: 'local',
      model: server.model,
      local: { cwd: directory },
      plugins,
    })
    try {
      await (await agent.send('Say hi.')).wait()
    } finally {
      await agent[Symbol.asyncDispose]()
      await server.close()
    }

    expect(replies).toHaveLength(1)
    // The scripted server reports one prompt token and one completion token per call.
    expect(replies[0]!.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 })
    const record = usageFromRun(replies[0]!, { model: server.model.id, userId: 'u1' })
    expect(record.tokens).toEqual({ input: 1, output: 1 })
    // The local model has no price in the registry: recorded as unpriced, not as free.
    expect(record.priced).toBe(false)

    await expect.poll(() => ends.length).toBe(1)
    expect(usageFromRun(ends[0]!, { model: server.model.id }).tokens).toEqual({
      input: 1,
      output: 1,
    })
  })
})
