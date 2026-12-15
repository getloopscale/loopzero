import type { Workflow, WorkflowRun } from 'loopzero-sdk/workflow'

import { defineJob } from './define-job.js'
import { RetryLaterError } from './job-backend.js'
import type { JobContext, JobDefinition, JobOptions } from './job-types.js'

/** Long enough for the default run lease of a worker that died (30 s) to end within a few attempts. */
const HELD_RUN_RETRY_SECONDS = 10
const DEFAULT_MAX_ATTEMPTS = 5
const DEFAULT_MAX_RUN_SECONDS = 3600

export interface WorkflowJobOptions<TInput> extends Pick<
  JobOptions<TInput>,
  'input' | 'maxAttempts' | 'maxRunSeconds'
> {
  /**
   * The workflow to run. Give it `persistence: { durability: 'step' }` on a store every worker
   * shares, such as `PostgresWorkflowSnapshotStore`; without step durability each attempt starts
   * from the first step.
   */
  // `Pick` leaves the class's private fields out, so a workflow built with another installed copy of
  // the SDK type-checks too.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the output is not read here
  workflow: Pick<Workflow<TInput, any>, 'run' | 'listRuns'>
}

/** The workflow run of a job ended as `failed`; the job is retried while it has attempts left. */
export class WorkflowJobFailedError extends Error {
  readonly code = 'WORKFLOW_JOB_FAILED'
  readonly runId: string
  constructor(run: WorkflowRun) {
    const why = run.error ? `${run.error.name}: ${run.error.message}` : 'no error was reported'
    super(`Workflow "${run.name}" run "${run.id}" ended as ${run.status} (${why})`)
    this.name = 'WorkflowJobFailedError'
    this.runId = run.id
  }
}

/** Start the run on the first attempt, or continue it from its last checkpoint on a later one. */
async function startOrContinue<TInput>(
  workflow: WorkflowJobOptions<TInput>['workflow'],
  ctx: JobContext<TInput>,
): Promise<WorkflowRun | undefined> {
  const { jobId: runId, signal } = ctx
  const stored = (await workflow.listRuns()).find((run) => run.runId === runId)
  if (stored === undefined) return workflow.run(ctx.input, { runId, signal })
  // It waits for `Workflow.resume()` with a payload: an attempt must not answer for a person.
  if (stored.status === 'suspended') return undefined
  // The class that built the workflow, not an import: an app can hold a second copy of the SDK, whose
  // in-memory store would not have this run.
  const sdkWorkflow = workflow.constructor as unknown as typeof Workflow
  return sdkWorkflow.resume({ workflow: workflow as Workflow, runId, signal })
}

/**
 * Declare a job that runs an SDK workflow and survives a deploy. The job id is the run id, so every
 * attempt works on one run: the first starts it and a later one continues from the step after the
 * last checkpoint. When the worker stops, the step in progress is aborted and another worker runs it.
 *
 * A step that was interrupted runs again, and so does the whole workflow if the process dies between
 * the end of the run and the job's ack. Give side effects an idempotency key made of `ctx.runId` and
 * the step id. A run that suspends ends the job; resume it with `Workflow.resume()`.
 *
 * @example
 * ```ts
 * // server/jobs/publish-report.ts
 * export default defineWorkflowJob('publish-report', { workflow: publishReport })
 * ```
 */
export function defineWorkflowJob<TInput = unknown>(
  name: string,
  options: WorkflowJobOptions<TInput>,
): JobDefinition<TInput> {
  return defineJob<TInput>(name, {
    input: options.input,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    maxRunSeconds: options.maxRunSeconds ?? DEFAULT_MAX_RUN_SECONDS,
    handOffOnShutdown: true,
    async handler(ctx) {
      let run: WorkflowRun | undefined
      try {
        run = await startOrContinue(options.workflow, ctx)
      } catch (err) {
        if (err instanceof Error && err.name === 'WorkflowAlreadyRunningError') {
          throw new RetryLaterError(err.message, HELD_RUN_RETRY_SECONDS)
        }
        throw err
      }
      if (run === undefined || run.status === 'completed' || run.status === 'suspended') return
      ctx.signal.throwIfAborted()
      throw new WorkflowJobFailedError(run)
    },
  })
}
