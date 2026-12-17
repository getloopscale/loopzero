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
  /**
   * The run id, read from the job's input. A route that enqueues the job does not learn the job id
   * until the response is sent, so it picks the run id (a UUID, say), puts it in the input and
   * answers with it. Two jobs whose input gives the same id work on the same run. Default: the job id.
   */
  runId?: (input: TInput) => string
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
  options: WorkflowJobOptions<TInput>,
  ctx: JobContext<TInput>,
): Promise<WorkflowRun | undefined> {
  const { workflow } = options
  const { signal } = ctx
  const runId = options.runId === undefined ? ctx.jobId : options.runId(ctx.input)
  const stored = (await workflow.listRuns()).find((run) => run.runId === runId)
  if (stored === undefined) return workflow.run(ctx.input, { runId, signal })
  // It waits for `Workflow.resume()` with a payload: an attempt must not answer for a person.
  if (stored.status === 'suspended') return undefined
  return resumeWith(workflow, { runId, signal })
}

/** Continue a run through the class that built the workflow. */
function resumeWith(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the output is not read here
  workflow: Pick<Workflow<any, any>, 'run' | 'listRuns'>,
  opts: { runId: string; signal: AbortSignal; payload?: unknown },
): Promise<WorkflowRun> {
  // The class that built the workflow, not an import: an app can hold a second copy of the SDK, whose
  // in-memory store would not have this run.
  const sdkWorkflow = workflow.constructor as unknown as typeof Workflow
  return sdkWorkflow.resume({ workflow: workflow as Workflow, ...opts })
}

/** Run one attempt and turn the outcome into the job's: a held run retries later, a failed one throws. */
async function settle(
  ctx: { signal: AbortSignal },
  attempt: () => Promise<WorkflowRun | undefined>,
): Promise<void> {
  let run: WorkflowRun | undefined
  try {
    run = await attempt()
  } catch (err) {
    if (err instanceof Error && err.name === 'WorkflowAlreadyRunningError') {
      throw new RetryLaterError(err.message, HELD_RUN_RETRY_SECONDS)
    }
    throw err
  }
  if (run === undefined || run.status === 'completed' || run.status === 'suspended') return
  ctx.signal.throwIfAborted()
  throw new WorkflowJobFailedError(run)
}

/**
 * Declare a job that runs an SDK workflow and survives a deploy. The run id is the job id, or the one
 * `runId` reads from the input, so every attempt works on one run: the first starts it and a later one continues from the step after the
 * last checkpoint. When the worker stops, the step in progress is aborted and another worker runs it.
 *
 * A step that was interrupted runs again, and so does the whole workflow if the process dies between
 * the end of the run and the job's ack. Give side effects an idempotency key made of `ctx.runId` and
 * the step id. A run that suspends ends the job; continue it with a {@link defineWorkflowResumeJob}
 * job, or with `Workflow.resume()`.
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
    handler: (ctx) => settle(ctx, () => startOrContinue(options, ctx)),
  })
}

/** The input of a {@link defineWorkflowResumeJob} job: the decision for one suspended step. */
export interface WorkflowResumeJobInput<TPayload = unknown> {
  /** The run to continue. */
  runId: string
  /** The step the run is suspended at, as `listRuns()` reports it in `currentStepId`. */
  stepId: string
  /** The input of the step after the suspend point, checked against the step's `payloadSchema`. */
  payload?: TPayload
}

export interface WorkflowResumeJobOptions<TPayload> extends Pick<
  JobOptions<WorkflowResumeJobInput<TPayload>>,
  'input' | 'maxAttempts' | 'maxRunSeconds'
> {
  /** The workflow the run belongs to, with the same persistence the run was started with. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the output is not read here
  workflow: Pick<Workflow<any, any>, 'run' | 'listRuns'>
}

/** Resume the run at the decided step, continue it after a lost worker, or do nothing. */
async function resumeOrContinue<TPayload>(
  workflow: WorkflowResumeJobOptions<TPayload>['workflow'],
  ctx: JobContext<WorkflowResumeJobInput<TPayload>>,
): Promise<WorkflowRun | undefined> {
  const { runId, stepId, payload } = ctx.input
  const { signal } = ctx
  const stored = (await workflow.listRuns()).find((run) => run.runId === runId)
  // No snapshot: the run completed, or never existed. Suspended elsewhere: the decision was already
  // applied and the run stopped at a later gate, or the decision is for a step it never reached.
  if (stored === undefined) return undefined
  if (stored.status === 'suspended') {
    if (stored.currentStepId !== stepId) return undefined
    return resumeWith(workflow, { runId, signal, ...(payload === undefined ? {} : { payload }) })
  }
  // A delivery resumed it and its worker stopped: continue from the last checkpoint, payload applied.
  return resumeWith(workflow, { runId, signal })
}

/**
 * Declare a job that continues a suspended workflow run with a decision, so the steps after an
 * approval gate run in a worker and not in the request that carried the decision. Enqueue it with
 * `{ runId, stepId, payload }`; `payload` becomes the input of the step after `stepId`.
 *
 * A redelivered job does not apply its decision twice: it resumes only a run suspended at `stepId`.
 * A run that a delivery resumed and whose worker stopped continues from its last checkpoint, and the
 * job is retried later while another worker holds the run. A run that ends as `failed` throws
 * {@link WorkflowJobFailedError}, as in {@link defineWorkflowJob}.
 *
 * @example
 * ```ts
 * // server/jobs/approve-video.ts
 * export default defineWorkflowResumeJob('approve-video', { workflow: videoPipeline })
 * // in a route
 * ctx.queue.enqueue('approve-video', { runId, stepId: 'script-gate', payload: { approved: true } })
 * ```
 */
export function defineWorkflowResumeJob<TPayload = unknown>(
  name: string,
  options: WorkflowResumeJobOptions<TPayload>,
): JobDefinition<WorkflowResumeJobInput<TPayload>> {
  return defineJob<WorkflowResumeJobInput<TPayload>>(name, {
    input: options.input,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    maxRunSeconds: options.maxRunSeconds ?? DEFAULT_MAX_RUN_SECONDS,
    handOffOnShutdown: true,
    handler: (ctx) => settle(ctx, () => resumeOrContinue(options.workflow, ctx)),
  })
}
