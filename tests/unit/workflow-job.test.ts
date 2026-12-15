import type { SDKAgent } from 'loopzero-sdk'
import { agentStep, fn, Workflow } from 'loopzero-sdk/workflow'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import type { JobDefinition } from '../../packages/loopzero/src/server/jobs/job-types.js'
import { createJobWorker } from '../../packages/loopzero/src/server/jobs/job-worker.js'
import { defineWorkflowJob } from '../../packages/loopzero/src/server/jobs/workflow-job.js'

/** What each attempt of a workflow job does with the run stored under its job id. */

let backend: InMemoryJobBackend

afterEach(() => {
  backend.destroy()
  vi.restoreAllMocks()
})

describe('defineWorkflowJob', () => {
  it('continues a failed run from the step that failed', async () => {
    backend = new InMemoryJobBackend()
    const calls: string[] = []
    const workflow = Workflow.create<string, string>({
      name: 'retry',
      persistence: { backend: 'memory', durability: 'step' },
    })
      .then<string>(
        fn<string, string>('first', (input) => {
          calls.push('first')
          return input
        }),
      )
      .then<string>(
        fn<string, string>('second', (input) => {
          calls.push('second')
          if (calls.length === 2) throw new Error('flaky')
          return input
        }),
      )
      .commit()
    const runner = createJobRunner(backend, [
      defineWorkflowJob('retry', { workflow }) as JobDefinition,
    ])
    await backend.enqueue({ name: 'retry', input: 'x' })

    await runner.tick()
    await runner.tick()

    expect(calls).toEqual(['first', 'second', 'second'])
    expect(await backend.dequeue({})).toEqual([])
  })

  it('leaves a suspended run waiting when the job is delivered again', async () => {
    backend = new InMemoryJobBackend()
    const after: unknown[] = []
    const workflow = Workflow.create<string, string>({
      name: 'approval',
      persistence: { backend: 'memory', durability: 'step' },
    })
      .then<string>(
        fn<string, string>('ask', async (_input, ctx) => {
          await ctx.suspend({ awaiting: 'approval' })
          return 'never'
        }),
      )
      .then<string>(
        fn<string, string>('publish', (input) => {
          after.push(input)
          return input
        }),
      )
      .commit()
    const job = defineWorkflowJob('approval', { workflow }) as JobDefinition
    const { jobId } = await backend.enqueue({ name: 'approval', input: 'x', maxAttempts: 5 })
    vi.spyOn(backend, 'ack').mockImplementationOnce((id, fence) => backend.release(id, fence))
    const runner = createJobRunner(backend, [job])

    await runner.tick()
    await runner.tick()

    expect(after).toEqual([])
    expect(await workflow.listRuns()).toMatchObject([{ runId: jobId, status: 'suspended' }])
    expect(await backend.dequeue({})).toEqual([])
  })

  it('cancels an agent turn when the worker stops and runs it on the next one', async () => {
    backend = new InMemoryJobBackend()
    const cancelled = vi.fn()
    const answers: string[] = []
    const agent = (send: () => unknown) =>
      ({ agentId: 'writer', send: () => Promise.resolve(send()) }) as unknown as SDKAgent
    const job = (writer: SDKAgent) =>
      defineWorkflowJob('turn', {
        workflow: Workflow.create<string, string>({
          name: 'turn',
          persistence: { backend: 'memory', durability: 'step' },
        })
          .then<string>(fn<string, string>('prepare', (input) => input))
          .then<string>(agentStep('write', writer, (input) => `write ${String(input)}`))
          .then<string>(
            fn<string, string>('keep', (input) => {
              answers.push(input)
              return input
            }),
          )
          .commit(),
      }) as JobDefinition
    const sent = vi.fn(() => ({ wait: () => new Promise(() => {}), cancel: cancelled }))
    const worker = createJobWorker(createJobRunner(backend, [job(agent(sent))]), {
      pollIntervalMs: 5,
    })
    worker.start()
    await backend.enqueue({ name: 'turn', input: 'a note' })
    await vi.waitFor(() => {
      expect(sent).toHaveBeenCalled()
    })

    await worker.stop()
    const finishing = agent(() => ({
      wait: () => Promise.resolve({ status: 'finished', result: 'the note' }),
    }))
    await createJobRunner(backend, [job(finishing)]).tick()

    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(answers).toEqual(['the note'])
  })
})
