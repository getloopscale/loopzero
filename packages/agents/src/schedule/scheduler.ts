// B-396 — the scheduler: the SDK `Cron` is the timer, and each fire reaches our code through its
// public `workflow` target (plan D1). The SDK's own fire handler drops the run's text, so the prompt,
// the delivery, the suppression and the previous output are all decided here.
import { Cron } from 'loopzero-sdk'
import { fn, Workflow } from 'loopzero-sdk/workflow'

import {
  IntervalScheduleError,
  pacingInstruction,
  readEveryInterval,
  readNextRunChoice,
  readRunAt,
} from './interval-schedule.js'
import type { JobStore, ScheduledJob, ScheduleTarget } from './job-store.js'
import {
  buildScheduledPrompt,
  PREVIOUS_OUTPUT_LIMIT,
  readDone,
  readScheduledAnswer,
  UNTIL_DONE_INSTRUCTION,
} from './scheduled-prompt.js'
import { registerInterval, registerOnce, type TimerState } from './scheduler-timers.js'

/** What one run of a scheduled prompt produced. */
export type RunResult = { ok: true; text: string } | { ok: false; error: string }

/**
 * Runs one prompt on an agent. `signal` is aborted when the scheduler stops. `job` is the job that
 * fired, so a host can run it as the agent its `agent` names; the scheduler always passes it, and
 * it is optional only so a port can still be called directly with a bare prompt.
 */
export type RunPort = (
  prompt: string,
  signal: AbortSignal,
  job?: ScheduledJob,
) => Promise<RunResult>

/** What a delivery attempt reports. `error.code` names why nothing was sent. */
export interface DeliveryResult {
  ok: boolean
  error?: { code: string }
}

/** Sends one text to one target. */
export type DeliverPort = (target: ScheduleTarget, text: string) => Promise<DeliveryResult>

/** How one fire ended. */
export type FireOutcome =
  | 'delivered'
  | 'suppressed'
  | 'failed'
  | 'skipped'
  | 'empty'
  | 'undelivered'
  | 'cancelled'

/** One finished fire, as the run history keeps it. */
export interface ScheduledRun {
  readonly jobId: string
  /** Unix ms. */
  readonly startedAt: number
  /** Unix ms. */
  readonly endedAt: number
  readonly outcome: FireOutcome
}

/** What `update` may change on a stored job. Everything else (id, target, agent, pacing) stays. */
export interface ScheduledJobChanges {
  readonly name?: string
  readonly cron?: string
  /** An IANA timezone; `null` removes it. */
  readonly timezone?: string | null
  readonly prompt?: string
}

/** A job kept out of the store, whose prompt is read on each fire (`undefined` or blank: no run). */
export interface TransientJobOptions {
  durable: false
  prompt: () => Promise<string | undefined>
}

export interface CreateSchedulerOptions {
  store: JobStore
  run: RunPort
  deliver: DeliverPort
  /** Where an undelivered answer is reported. Defaults to stderr. */
  write?: (line: string) => void
}

export interface Scheduler {
  /**
   * Register every stored job with the SDK `Cron` (an `@every` job on this scheduler's own timer)
   * and start its timer. A job that is refused is reported through `write` and skipped; after
   * `stop()` this does nothing.
   */
  start(): Promise<void>
  /** Abort in-flight runs, wait for them, and remove every timer and SDK job this scheduler registered. */
  stop(): Promise<void>
  /**
   * Register `job`, then store it. A cron expression goes to the SDK `Cron` (a rejected cron throws,
   * nothing stored). `@every <duration>` runs on this scheduler's own timer, from one second up: a
   * fixed interval measured from `createdAt`, or, with `pacing`, a self-paced job whose run picks the
   * next delay (`[NEXT <duration>]`, clamped to the pacing, the `@every` delay when it picks none or
   * an unreadable one). An unusable `@every`, a pacing without one, or a timezone on one raises
   * `IntervalScheduleError` and stores nothing.
   */
  add(job: ScheduledJob, transient?: TransientJobOptions): Promise<{ nextRunAt?: number }>
  /** Resolves `true` when a durable job was held and is now gone. */
  cancel(id: string): Promise<boolean>
  /** The durable jobs. */
  list(): ScheduledJob[]
  /**
   * Run one fire of `id` now. Never rejects. It leaves the job's own next run where it was; a
   * self-paced job's choice of delay is applied only to the runs its timer starts.
   */
  fire(id: string): Promise<FireOutcome>
  /** How many fires of `id` were skipped because its previous fire was still running. */
  skipped(id: string): number
  /**
   * Stop the timer of the durable job `id` and store it as paused; a restart keeps it paused.
   * Resolves `false` when no durable job has that id, and `true` when it is (now or already) paused.
   */
  pause(id: string): Promise<boolean>
  /** Give a paused durable job its timer back and store it unpaused. `false` when no durable job has that id. */
  resume(id: string): Promise<boolean>
  /**
   * Change a durable job's name, cron, timezone or prompt. The new schedule is registered before it
   * is stored, so a refused cron throws and leaves the job as it was. A paused job stays paused.
   * Resolves the stored job, or `undefined` when no durable job has that id.
   */
  update(id: string, changes: ScheduledJobChanges): Promise<ScheduledJob | undefined>
  /**
   * The fires since this scheduler was created, newest first, at most the last 200 across all jobs;
   * with `id`, only that job's. Skipped ticks are left out, as `skipped` counts them.
   */
  runs(id?: string): readonly ScheduledRun[]
}

/** How many finished fires `runs` keeps. */
const RUN_HISTORY_LIMIT = 200

interface TransientJob {
  job: ScheduledJob
  prompt: () => Promise<string | undefined>
  previousOutput?: string
}

/** Everything one scheduler holds; the functions below share it instead of one long closure. */
interface SchedulerState extends TimerState {
  readonly run: RunPort
  readonly deliver: DeliverPort
  readonly sdkIds: Map<string, string>
  readonly transients: Map<string, TransientJob>
  readonly inFlight: Map<string, { controller: AbortController; done: Promise<FireOutcome> }>
  readonly skips: Map<string, number>
  readonly history: ScheduledRun[]
  stopped: boolean
  started: boolean
}

async function register(s: SchedulerState, job: ScheduledJob): Promise<{ nextRunAt?: number }> {
  const runAt = readRunAt(job.cron)
  if (runAt !== undefined) return registerOnce(s, job, runAt)
  const everyMs = readEveryInterval(job.cron)
  if (everyMs !== undefined) return registerInterval(s, job, everyMs)
  if (job.pacing !== undefined) {
    throw new IntervalScheduleError(`job ${job.id}: a pacing needs an @every cron, not ${job.cron}`)
  }
  const workflow = Workflow.create({ name: `scheduled-${job.id}` })
    .then(
      fn('fire', () => {
        // Not awaited: an overlapping tick must reach `fire` to be counted as skipped, and the
        // workflow's own single-flight lock would otherwise refuse it before our code sees it.
        void fire(s, job.id)
        return 'started'
      }),
    )
    .commit()
  const created = await Cron.create({
    cron: job.cron,
    ...(job.timezone === undefined ? {} : { timezone: job.timezone }),
    name: job.id,
    workflow,
  })
  s.sdkIds.set(job.id, created.id)
  return created.nextRunAt === undefined ? {} : { nextRunAt: created.nextRunAt }
}

/** `register`, with a refusal reported instead of thrown: for a job that was already running. */
function registerOrReport(s: SchedulerState, job: ScheduledJob): Promise<unknown> {
  return register(s, job).catch((error: unknown) => {
    reportFailure(s.write, job, error)
  })
}

async function unregister(s: SchedulerState, id: string): Promise<void> {
  const interval = s.intervals.get(id)
  if (interval !== undefined) {
    clearTimeout(interval.timer)
    s.intervals.delete(id)
    s.choices.delete(id)
    return
  }
  const sdkId = s.sdkIds.get(id)
  if (sdkId === undefined) return
  // The mapping goes only once the SDK job is gone: a delete that throws leaves the job with its
  // timer handle, so a later cancel can still remove it (review finding #83).
  await Cron.delete(sdkId)
  s.sdkIds.delete(id)
}

/** A stop, or a cancel of this job while it ran, wins: nothing is stored or sent after it (EC-1, EC-2). */
function cancelledDuring(s: SchedulerState, id: string, signal: AbortSignal): boolean {
  return signal.aborted || s.stopped || (!s.transients.has(id) && s.store.get(id) === undefined)
}

async function runOnce(s: SchedulerState, id: string, signal: AbortSignal): Promise<FireOutcome> {
  const built = await promptOf(s.store, s.transients, id)
  if (built === undefined) return 'empty'
  const { job, prompt } = built
  const result = await runCaught(s.run, prompt, signal, job)
  if (cancelledDuring(s, id, signal)) return 'cancelled'
  if (!result.ok) {
    await sendOrReport(
      s.deliver,
      s.write,
      job,
      `Scheduled job ${job.name ?? job.id} failed: ${result.error}`,
    )
    return 'failed'
  }
  let text = result.text
  if (job.pacing !== undefined) {
    const read = readNextRunChoice(text)
    text = read.text
    s.choices.set(id, read.choice)
  }
  let done = false
  if (job.untilDone === true) ({ text, done } = readDone(text))
  if (!(await remember(s.store, s.transients, id, text))) return 'cancelled'
  // Before the delivery, so an answer that could not be sent is reported once and not on every tick.
  if (done) {
    await pause(s, id).catch((error: unknown) => {
      reportFailure(s.write, job, error)
    })
  }
  const answer = readScheduledAnswer(text)
  if (answer.kind === 'silent') return 'suppressed'
  return (await sendOrReport(s.deliver, s.write, job, answer.text)) ? 'delivered' : 'undelivered'
}

function fire(s: SchedulerState, id: string): Promise<FireOutcome> {
  if (s.stopped) return Promise.resolve('cancelled')
  if (s.inFlight.has(id)) {
    const count = (s.skips.get(id) ?? 0) + 1
    s.skips.set(id, count)
    s.write(skipLine(jobName(s.store, s.transients, id), count))
    return Promise.resolve('skipped')
  }
  const controller = new AbortController()
  const startedAt = Date.now()
  const done = runOnce(s, id, controller.signal)
    .catch((error: unknown) => {
      s.write(`scheduler: job ${id}: ${error instanceof Error ? error.message : String(error)}`)
      return 'failed' as const
    })
    .then((outcome) => {
      s.history.unshift({ jobId: id, startedAt, endedAt: Date.now(), outcome })
      s.history.length = Math.min(s.history.length, RUN_HISTORY_LIMIT)
      return outcome
    })
    .finally(() => s.inFlight.delete(id))
  s.inFlight.set(id, { controller, done })
  return done
}

async function start(s: SchedulerState): Promise<void> {
  // A start that arrives after `stop()` (a shutdown during the host's start) registers nothing.
  if (s.stopped) return
  for (const job of s.store.list()) {
    if (job.paused === true || s.sdkIds.has(job.id) || s.intervals.has(job.id)) continue
    // One job the SDK refuses (a hand-edited cron) is reported and skipped; the others still run.
    await registerOrReport(s, job)
  }
  await Cron.start()
  s.started = true
  for (const held of s.intervals.values()) {
    held.begin?.()
    held.begin = undefined
  }
}

async function stop(s: SchedulerState): Promise<void> {
  s.stopped = true
  const running = [...s.inFlight.values()]
  for (const entry of running) entry.controller.abort()
  await Promise.all(running.map((entry) => entry.done))
  await Promise.all([...s.followUps])
  for (const id of [...s.sdkIds.keys(), ...s.intervals.keys()]) await unregister(s, id)
  s.transients.clear()
  // `Cron.stop()` is process-global: it clears every SDK timer, another scheduler's or the
  // consumer's own. Stop it only when no SDK job is left once this scheduler's are deleted.
  if ((await Cron.status()).jobCount === 0) await Cron.stop()
}

async function add(
  s: SchedulerState,
  job: ScheduledJob,
  transient?: TransientJobOptions,
): Promise<{ nextRunAt?: number }> {
  if (job.paused === true && transient === undefined) {
    await s.store.put(job)
    return {}
  }
  const next = await register(s, job)
  if (transient !== undefined) {
    s.transients.set(job.id, { job, prompt: transient.prompt })
    return next
  }
  try {
    await s.store.put(job)
  } catch (error) {
    await unregister(s, job.id)
    throw error
  }
  return next
}

async function cancel(s: SchedulerState, id: string): Promise<boolean> {
  const held = s.store.get(id)
  await unregister(s, id)
  if (s.transients.delete(id)) return true
  return removeOrRestore(s.store, id, () =>
    held === undefined ? undefined : registerOrReport(s, held),
  )
}

async function pause(s: SchedulerState, id: string): Promise<boolean> {
  const job = s.store.get(id)
  if (job === undefined) return false
  if (job.paused === true) return true
  await unregister(s, id)
  try {
    await s.store.put({ ...job, paused: true })
  } catch (error) {
    if (!s.stopped) await register(s, job)
    throw error
  }
  return true
}

async function resume(s: SchedulerState, id: string): Promise<boolean> {
  const job = s.store.get(id)
  if (job === undefined) return false
  if (job.paused !== true) return true
  const running: ScheduledJob = { ...job }
  delete running.paused
  if (!s.stopped) await register(s, running)
  try {
    await s.store.put(running)
  } catch (error) {
    await unregister(s, id)
    throw error
  }
  return true
}

async function update(
  s: SchedulerState,
  id: string,
  changes: ScheduledJobChanges,
): Promise<ScheduledJob | undefined> {
  const job = s.store.get(id)
  if (job === undefined) return undefined
  const { timezone, ...rest } = changes
  const next: ScheduledJob = { ...job, ...rest }
  if (timezone === null) delete next.timezone
  else if (timezone !== undefined) next.timezone = timezone
  const live = job.paused !== true && !s.stopped
  if (live) await unregister(s, id)
  try {
    // A paused job's new schedule is checked the same way, then its timer is taken away again.
    if (!s.stopped) await register(s, next)
    if (!live) await unregister(s, id)
  } catch (error) {
    if (live) await registerOrReport(s, job)
    throw error
  }
  try {
    await s.store.put(next)
  } catch (error) {
    if (live) {
      await unregister(s, id)
      await registerOrReport(s, job)
    }
    throw error
  }
  return next
}

/**
 * Build a scheduler over `store`. `run` and `deliver` are the caller's ports (plan D1). Its timers
 * are the SDK `Cron`, which is process-global: `stop()` deletes this scheduler's own SDK jobs and
 * stops the SDK timer only when no other SDK job is left in the process.
 */
export function createScheduler(options: CreateSchedulerOptions): Scheduler {
  const { store, run, deliver } = options
  const transients = new Map<string, TransientJob>()
  const s: SchedulerState = {
    store,
    run,
    deliver,
    write: options.write ?? ((line: string) => process.stderr.write(`${line}\n`)),
    sdkIds: new Map(),
    transients,
    inFlight: new Map(),
    skips: new Map(),
    intervals: new Map(),
    choices: new Map(),
    followUps: new Set(),
    history: [],
    fire: (id) => fire(s, id),
    nameOf: (id) => jobName(store, transients, id),
    stopped: false,
    started: false,
  }
  return {
    start: () => start(s),
    stop: () => stop(s),
    add: (job, transient) => add(s, job, transient),
    cancel: (id) => cancel(s, id),
    list: () => store.list(),
    fire: s.fire,
    skipped: (id) => s.skips.get(id) ?? 0,
    pause: (id) => pause(s, id),
    resume: (id) => resume(s, id),
    update: (id, changes) => update(s, id, changes),
    runs: (id) =>
      id === undefined ? [...s.history] : s.history.filter((entry) => entry.jobId === id),
  }
}

function skipLine(name: string, count: number): string {
  return `scheduler: job ${name}: fire skipped, the previous fire still runs (${String(count)} skipped)`
}

function reportFailure(write: (line: string) => void, job: ScheduledJob, error: unknown): void {
  write(
    `scheduler: job ${job.name ?? job.id}: ${error instanceof Error ? error.message : String(error)}`,
  )
}

async function sendOrReport(
  deliver: DeliverPort,
  write: (line: string) => void,
  job: ScheduledJob,
  text: string,
): Promise<boolean> {
  let result: DeliveryResult
  try {
    result = await deliver(job.target, text)
  } catch {
    result = { ok: false, error: { code: 'deliver_threw' } }
  }
  if (!result.ok) {
    write(
      `scheduler: job ${job.name ?? job.id}: ${job.target.platform}: ${result.error?.code ?? 'unknown'}`,
    )
  }
  return result.ok
}

/**
 * Remove `id` from the store. When the save fails the job is still stored, so `restore` gives it its
 * timer back: it neither stays listed without firing nor fires untracked after a restart.
 */
async function removeOrRestore(
  store: JobStore,
  id: string,
  restore: () => Promise<unknown> | undefined,
): Promise<boolean> {
  try {
    return await store.remove(id)
  } catch (error) {
    await restore()
    throw error
  }
}

function jobName(
  store: JobStore,
  transients: ReadonlyMap<string, TransientJob>,
  id: string,
): string {
  return (transients.get(id)?.job ?? store.get(id))?.name ?? id
}

async function promptOf(
  store: JobStore,
  transients: ReadonlyMap<string, TransientJob>,
  id: string,
): Promise<{ job: ScheduledJob; prompt: string } | undefined> {
  const transient = transients.get(id)
  if (transient !== undefined) {
    const task = (await transient.prompt())?.trim()
    if (task === undefined || task === '') return undefined
    return {
      job: transient.job,
      prompt: withEnding(transient.job, buildScheduledPrompt(task, transient.previousOutput)),
    }
  }
  const job = store.get(id)
  if (job === undefined) return undefined
  return { job, prompt: withEnding(job, buildScheduledPrompt(job.prompt, job.previousOutput)) }
}

/** What the job adds after its task: how a self-paced one picks its next delay, how an `untilDone` one ends. */
function withEnding(job: ScheduledJob, base: string): string {
  const prompt = job.untilDone === true ? `${base}\n\n${UNTIL_DONE_INSTRUCTION}` : base
  const everyMs = job.pacing === undefined ? undefined : readEveryInterval(job.cron)
  if (job.pacing === undefined || everyMs === undefined) return prompt
  return `${prompt}\n\n${pacingInstruction(job.pacing, everyMs)}`
}

async function remember(
  store: JobStore,
  transients: ReadonlyMap<string, TransientJob>,
  id: string,
  text: string,
): Promise<boolean> {
  const transient = transients.get(id)
  // Only the tail is ever read back (`buildScheduledPrompt`), so only the tail is kept.
  const tail = text.slice(-PREVIOUS_OUTPUT_LIMIT)
  if (transient !== undefined) {
    transient.previousOutput = tail
    return true
  }
  return store.setPreviousOutput(id, tail)
}

/** Run the prompt; a run that throws is reported as a failed result, like one that ends `error`. */
async function runCaught(
  run: RunPort,
  prompt: string,
  signal: AbortSignal,
  job: ScheduledJob,
): Promise<RunResult> {
  try {
    return await run(prompt, signal, job)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
