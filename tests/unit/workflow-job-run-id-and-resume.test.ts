import { fn, Workflow } from 'loopzero-sdk/workflow'
import { afterEach, describe, expect, it } from 'vitest'

import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import type { JobDefinition } from '../../packages/loopzero/src/server/jobs/job-types.js'
import {
  defineWorkflowJob,
  defineWorkflowResumeJob,
} from '../../packages/loopzero/src/server/jobs/workflow-job.js'

/**
 * A route that enqueues a workflow job answers with the run id before the job runs, and a person's
 * decision continues a suspended run in a job, not in the request that carried the decision.
 */

let backend: InMemoryJobBackend

afterEach(() => {
  backend.destroy()
})

/** Two approval gates, each followed by a step that records the decision it got. */
function twoGates(name: string, seen: unknown[]) {
  return Workflow.create<{ videoId: string }>({
    name,
    persistence: { backend: 'memory', durability: 'step' },
  })
    .then(
      fn('script-gate', async (_input, ctx) => {
        await ctx.suspend({ awaiting: 'script' })
        return 'never'
      }),
    )
    .then(
      fn('render', (decision) => {
        seen.push(['render', decision])
        return decision
      }),
    )
    .then(
      fn('publish-gate', async (_input, ctx) => {
        await ctx.suspend({ awaiting: 'publish' })
        return 'never'
      }),
    )
    .then(
      fn('publish', (decision) => {
        seen.push(['publish', decision])
        return decision
      }),
    )
    .commit()
}

describe('defineWorkflowJob runId', () => {
  it('stores the run under the id the input carries', async () => {
    backend = new InMemoryJobBackend()
    const workflow = twoGates('video-id', [])
    const runner = createJobRunner(backend, [
      defineWorkflowJob('video-id', {
        workflow,
        runId: (input: { videoId: string }) => input.videoId,
      }) as JobDefinition,
    ])
    await backend.enqueue({ name: 'video-id', input: { videoId: 'video-42' } })

    await runner.tick()

    expect(await workflow.listRuns()).toMatchObject([
      { runId: 'video-42', status: 'suspended', currentStepId: 'script-gate' },
    ])
  })
})

describe('defineWorkflowResumeJob', () => {
  async function suspendedAtTheFirstGate(name: string, seen: unknown[]) {
    backend = new InMemoryJobBackend()
    const workflow = twoGates(name, seen)
    const runner = createJobRunner(backend, [
      defineWorkflowJob(name, {
        workflow,
        runId: (input: { videoId: string }) => input.videoId,
      }) as JobDefinition,
      defineWorkflowResumeJob(`${name}-resume`, { workflow }) as JobDefinition,
    ])
    await backend.enqueue({ name, input: { videoId: 'v1' } })
    await runner.tick()
    return { workflow, runner }
  }

  it('continues the run suspended at the step with the payload', async () => {
    const seen: unknown[] = []
    const { workflow, runner } = await suspendedAtTheFirstGate('resume-once', seen)

    await backend.enqueue({
      name: 'resume-once-resume',
      input: { runId: 'v1', stepId: 'script-gate', payload: { approved: true } },
    })
    await runner.tick()

    expect(seen).toEqual([['render', { approved: true }]])
    expect(await workflow.listRuns()).toMatchObject([
      { runId: 'v1', status: 'suspended', currentStepId: 'publish-gate' },
    ])
    expect(await backend.dequeue({})).toEqual([])
  })

  it('does not resume again when the same decision is delivered twice', async () => {
    const seen: unknown[] = []
    const { runner } = await suspendedAtTheFirstGate('resume-twice', seen)
    const decision = { runId: 'v1', stepId: 'script-gate', payload: { approved: true } }

    await backend.enqueue({ name: 'resume-twice-resume', input: decision })
    await runner.tick()
    await backend.enqueue({ name: 'resume-twice-resume', input: decision })
    await runner.tick()

    expect(seen).toEqual([['render', { approved: true }]])
  })
})

describe('onSuspended', () => {
  it('reports each gate the run stops at, from the start job and from the resume job', async () => {
    backend = new InMemoryJobBackend()
    const workflow = twoGates('gates-reported', [])
    const stops: string[] = []
    const onSuspended = ({ runId, stepId }: { runId: string; stepId: string }) => {
      stops.push(`${runId}:${stepId}`)
    }
    const runner = createJobRunner(backend, [
      defineWorkflowJob('gates-reported', {
        workflow,
        runId: (input: { videoId: string }) => input.videoId,
        onSuspended,
      }) as JobDefinition,
      defineWorkflowResumeJob('gates-reported-resume', { workflow, onSuspended }) as JobDefinition,
    ])

    await backend.enqueue({ name: 'gates-reported', input: { videoId: 'v9' } })
    await runner.tick()
    await backend.enqueue({
      name: 'gates-reported-resume',
      input: { runId: 'v9', stepId: 'script-gate', payload: { approved: true } },
    })
    await runner.tick()

    expect(stops).toEqual(['v9:script-gate', 'v9:publish-gate'])
  })

  it('reports the gate again when the start job is delivered again', async () => {
    backend = new InMemoryJobBackend()
    const workflow = twoGates('gates-redelivered', [])
    const stops: string[] = []
    const runner = createJobRunner(backend, [
      defineWorkflowJob('gates-redelivered', {
        workflow,
        runId: (input: { videoId: string }) => input.videoId,
        onSuspended: ({ stepId }) => {
          stops.push(stepId)
        },
      }) as JobDefinition,
    ])

    await backend.enqueue({ name: 'gates-redelivered', input: { videoId: 'v3' } })
    await runner.tick()
    await backend.enqueue({ name: 'gates-redelivered', input: { videoId: 'v3' } })
    await runner.tick()

    expect(stops).toEqual(['script-gate', 'script-gate'])
  })
})
