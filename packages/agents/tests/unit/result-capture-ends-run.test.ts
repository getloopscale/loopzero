import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createResultCapture } from '../../src/index.js'

/**
 * getloopscale/loopzero#28: a model that calls `submit_result` again after each `ok` ran the
 * iteration budget out, and the run rejected although the capture held a valid answer.
 * `stopOnSubmit` ends the run on the first valid submission, through the SDK's `endsRun`.
 */
const schema = z.object({ answer: z.string() })
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'result-capture-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function run(
  cap: ReturnType<typeof createResultCapture>,
  steps: Parameters<typeof startScriptedModelServer>[0]['steps'],
) {
  const server = await startScriptedModelServer({ steps })
  const agent = await Agent.create({
    apiKey: 'local',
    model: server.model,
    local: { cwd: directory },
    tools: [cap.tool],
  })
  try {
    const result = await (await agent.send('Say hi.')).wait()
    return { result, calls: server.requests.length, server }
  } finally {
    await agent[Symbol.asyncDispose]()
    await server.close()
  }
}

describe('createResultCapture with stopOnSubmit', () => {
  it('marks the submit tool as ending the run, and leaves it off by default', () => {
    expect(createResultCapture(schema, { stopOnSubmit: true }).tool.endsRun).toBe(true)
    expect(createResultCapture(schema).tool.endsRun).toBeUndefined()
  })

  it('ends the run on the first valid submission, without another model call', async () => {
    const cap = createResultCapture(schema, { stopOnSubmit: true })
    const { result, calls } = await run(cap, [
      { toolCalls: [{ name: 'submit_result', input: { answer: 'hi' } }] },
    ])
    expect(result.status).toBe('finished')
    expect(calls).toBe(1)
    expect(cap.result()).toEqual({ answer: 'hi' })
  })

  it('lets the model correct an invalid submission before ending the run', async () => {
    const cap = createResultCapture(schema, { stopOnSubmit: true })
    const { result, calls } = await run(cap, [
      { toolCalls: [{ name: 'submit_result', input: { answer: 3 } }] },
      { toolCalls: [{ name: 'submit_result', input: { answer: 'hi' } }] },
    ])
    expect(result.status).toBe('finished')
    expect(calls).toBe(2)
    expect(cap.result()).toEqual({ answer: 'hi' })
  })
})
