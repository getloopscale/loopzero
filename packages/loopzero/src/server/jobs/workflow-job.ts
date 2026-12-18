import type { Workflow, WorkflowRun } from 'loopzero-sdk/workflow'

import { defineJob } from './define-job.js'
import { RetryLaterError } from './job-backend.js'
import type { JobContext, JobDefinition, JobFailure, JobOptions } from './job-types.js'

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
  /** Called when the run stops at a suspend step: see {@link WorkflowSuspendedHook}. */
  onSuspended?: WorkflowSuspendedHook<TInput>
  /**
   * Called once when the job gives up on the run: the last attempt failed, or the worker of the
   * last attempt died. The run's own status may still say
   * `running` when the worker died, so this is the signal to mark the app's record failed. Same rules
   * as the job's `onFailed`.
   */
  onFailed?: (failure: WorkflowJobFailure) => Promise<void> | void
}

/** What a workflow job's `onFailed` receives: the job's failure and the run it gave up on. */
export interface WorkflowJobFailure extends JobFailure {
  /**
   * The run the job worked on, from `runId` or the job id. Absent only when `runId` threw on an
   * input that did not parse, so no run was started.
   */
  readonly runId?: string
}

/** The run id of a failed job, or undefined when the input it was given cannot name one. */
function runIdOfFailure(
  // `never`: the input arrives untyped from the store, and any job's `runId` accepts it here.
  runId: ((input: never) => string) | undefined,
  failure: JobFailure,
): string | undefined {
  if (runId === undefined) return failure.jobId
  try {
    return runId(failure.input as never)
  } catch {
    // Only an input that failed its schema reaches here; the failure itself says so.
    return undefined
  }
}

/**
 * Told which suspend step a run stopped at, so the app can ask a person or a bot for the decision,
 * for instance by enqueueing a job that ends in a {@link defineWorkflowResumeJob} job. It runs before
 * the job is acknowledged, and again whenever the job is delivered for a run still suspended there,
 * so it may run more than once for one stop: key what it enqueues on `runId` and `stepId`. A throw
 * fails the attempt and the job is retried.
 */
export type WorkflowSuspendedHook<TInput = unknown> = (
  suspension: { runId: string; stepId: string },
  ctx: JobContext<TInput>,
) => void | Promise<void>

/** A run the attempt left suspended at `stepId` without running it (it was already waiting there). */
interface StillSuspended {
  readonly stillSuspendedAt: string
  readonly runId: string
}

/** What one attempt did: ran the workflow, found it waiting at a gate, or found nothing to do. */
type AttemptOutcome = WorkflowRun | StillSuspended | undefined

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
): Promise<AttemptOutcome> {
  const { workflow } = options
  const { signal } = ctx
  const runId = options.runId === undefined ? ctx.jobId : options.runId(ctx.input)
  const stored = (await workflow.listRuns()).find((run) => run.runId === runId)
  if (stored === undefined) return workflow.run(ctx.input, { runId, signal })
  // It waits for `Workflow.resume()` with a payload: an attempt must not answer for a person.
  if (stored.status === 'suspended') return { stillSuspendedAt: stored.currentStepId, runId }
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

/** The suspend step a run stopped at: the last step whose result is `suspended`. */
function suspendedStepOf(run: WorkflowRun): string | undefined {
  for (let index = run.stepResults.length - 1; index >= 0; index -= 1) {
    const step = run.stepResults[index]
    if (step.status === 'suspended') return step.stepId
  }
  return undefined
}

/**
 * Run one attempt and turn the outcome into the job's: a held run retries later, a failed one
 * throws, and a run waiting at a suspend step is reported to `onSuspended`.
 */
async function settle<TInput>(
  ctx: JobContext<TInput>,
  onSuspended: WorkflowSuspendedHook<TInput> | undefined,
  attempt: () => Promise<AttemptOutcome>,
): Promise<void> {
  let outcome: AttemptOutcome
  try {
    outcome = await attempt()
  } catch (err) {
    if (err instanceof Error && err.name === 'WorkflowAlreadyRunningError') {
      throw new RetryLaterError(err.message, HELD_RUN_RETRY_SECONDS)
    }
    throw err
  }
  if (outcome === undefined) return
  if ('stillSuspendedAt' in outcome) {
    await onSuspended?.({ runId: outcome.runId, stepId: outcome.stillSuspendedAt }, ctx)
    return
  }
  if (outcome.status === 'completed') return
  if (outcome.status === 'suspended') {
    const stepId = suspendedStepOf(outcome)
    if (stepId !== undefined) await onSuspended?.({ runId: outcome.id, stepId }, ctx)
    return
  }
  ctx.signal.throwIfAborted()
  throw new WorkflowJobFailedError(outcome)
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
    handler: (ctx) => settle(ctx, options.onSuspended, () => startOrContinue(options, ctx)),
    ...(options.onFailed === undefined
      ? {}
      : {
          onFailed: (failure: JobFailure) => {
            const runId = runIdOfFailure(options.runId, failure)
            return options.onFailed?.(runId === undefined ? failure : { ...failure, runId })
          },
        }),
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
  /**
   * Called when the resumed run stops at the next suspend step. It is not called for a delivery that
   * found the run at another step and did nothing. See {@link WorkflowSuspendedHook}.
   */
  onSuspended?: WorkflowSuspendedHook<WorkflowResumeJobInput<TPayload>>
  /**
   * Called once when the job has failed for good: its last attempt failed or the worker of its last
   * attempt died. `runId` is the run from the job's input, absent only when that input did not parse.
   * A throw here is logged and the job stays failed.
   */
  onFailed?: (failure: WorkflowJobFailure) => Promise<void> | void
}

/** The run id in a resume job's input, when the input carries one. */
function runIdOfResumeInput(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined
  const runId = (input as { runId?: unknown }).runId
  return typeof runId === 'string' ? runId : undefined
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
    handler: (ctx) =>
      settle(ctx, options.onSuspended, () => resumeOrContinue(options.workflow, ctx)),
    ...(options.onFailed === undefined
      ? {}
      : {
          onFailed: (failure: JobFailure) => {
            const runId = runIdOfResumeInput(failure.input)
            return options.onFailed?.(runId === undefined ? failure : { ...failure, runId })
          },
        }),
  })
}
