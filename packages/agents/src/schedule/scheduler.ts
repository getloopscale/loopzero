// B-396 — the scheduler: the SDK `Cron` is the timer, and each fire reaches our code through its
// public `workflow` target (plan D1). The SDK's own fire handler drops the run's text, so the prompt,
// the delivery, the suppression and the previous output are all decided here.
import { Cron } from 'loopzero-sdk'
import { fn, Workflow } from 'loopzero-sdk/workflow'

import {
  assertPacing,
  formatScheduleDuration,
  IntervalScheduleError,
  type NextRunChoice,
  pacingInstruction,
  type PacedDelay,
  readEveryInterval,
  readNextRunChoice,
  resolvePacedDelay,
  type SchedulePacing,
} from './interval-schedule.js'
import type { JobStore, ScheduledJob, ScheduleTarget } from './job-store.js'
import {
  buildScheduledPrompt,
  PREVIOUS_OUTPUT_LIMIT,
  readScheduledAnswer,
} from './scheduled-prompt.js'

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

/** The longest wait one `setTimeout` takes; a later run is reached by waiting again. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** An `@every` job held on this scheduler's own timer. */
interface IntervalJob {
  everyMs: number
  pacing?: SchedulePacing
  timer?: NodeJS.Timeout
  /** Arms the job's first timer; held until `start()` when the job was added before it. */
  begin?: () => void
}

interface TransientJob {
  job: ScheduledJob
  prompt: () => Promise<string | undefined>
  previousOutput?: string
}

/**
 * Build a scheduler over `store`. `run` and `deliver` are the caller's ports (plan D1). Its timers
 * are the SDK `Cron`, which is process-global: `stop()` deletes this scheduler's own SDK jobs and
 * stops the SDK timer only when no other SDK job is left in the process.
 */
export function createScheduler(options: CreateSchedulerOptions): Scheduler {
  const { store, run, deliver } = options
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`))
  const sdkIds = new Map<string, string>()
  const transients = new Map<string, TransientJob>()
  const inFlight = new Map<string, { controller: AbortController; done: Promise<FireOutcome> }>()
  const skips = new Map<string, number>()
  const intervals = new Map<string, IntervalJob>()
  /** The delay the last run of a self-paced job picked, read once its timer's fire settles. */
  const choices = new Map<string, NextRunChoice>()
  const followUps = new Set<Promise<void>>()
  const history: ScheduledRun[] = []
  let stopped = false
  let started = false

  /** Wake at `due`, in steps no longer than one timer takes, then run `onDue` once. */
  const arm = (id: string, due: number, onDue: () => void): void => {
    const held = intervals.get(id)
    if (held === undefined) return
    const handle = setTimeout(
      () => {
        if (intervals.get(id)?.timer !== handle) return
        held.timer = undefined
        if (Date.now() < due) arm(id, due, onDue)
        else onDue()
      },
      Math.min(Math.max(0, due - Date.now()), MAX_TIMER_MS),
    )
    held.timer = handle
  }

  const fireFixed = (id: string, everyMs: number, anchor: number): void => {
    // The next tick is armed before this one runs, so a slow run is counted as skipped, as a cron
    // job's overlapping tick is, and the steps stay on the same grid.
    arm(id, nextFixedRun(anchor, everyMs, Date.now()), () => {
      fireFixed(id, everyMs, anchor)
    })
    void fire(id)
  }

  const firePaced = (id: string): void => {
    // Tracked so `stop()` waits for the next-run write too, and nothing touches the store after it.
    const followUp: Promise<void> = fire(id).then(async (outcome) => {
      // A skipped tick found a manual fire running: its choice is the one to follow once it ends.
      if (outcome === 'skipped') await inFlight.get(id)?.done
      const held = intervals.get(id)
      if (outcome === 'cancelled' || held?.pacing === undefined) return
      const choice = choices.get(id) ?? { kind: 'none' }
      choices.delete(id)
      const delay = resolvePacedDelay(
        outcome === 'failed' ? { kind: 'none' } : choice,
        held.pacing,
        held.everyMs,
      )
      const at = Date.now() + delay.ms
      const name = jobName(store, transients, id)
      // A run that ended before a stop keeps its choice for the next start; only the timer is left out.
      if (!stopped)
        arm(id, at, () => {
          firePaced(id)
        })
      write(
        `scheduler: job ${name}: next run in ${formatScheduleDuration(delay.ms)} (${pacedReason(delay, choice, outcome)})`,
      )
      if (store.get(id) === undefined || store.setNextRunAt === undefined) return
      await store.setNextRunAt(id, at).catch((error: unknown) => {
        write(
          `scheduler: job ${name}: the next run was not kept, so a restart starts it again from its pacing minimum: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
    })
    followUps.add(followUp)
    void followUp.finally(() => followUps.delete(followUp))
  }

  const registerInterval = (job: ScheduledJob, everyMs: number): { nextRunAt: number } => {
    if (job.timezone !== undefined) {
      throw new IntervalScheduleError(`${job.cron}: an @every job takes no timezone`)
    }
    if (job.pacing !== undefined) assertPacing(job.pacing)
    const { pacing } = job
    const held: IntervalJob =
      pacing === undefined ? { everyMs } : { everyMs, pacing: { ...pacing } }
    // The first run, from a given moment: the next step of the grid, or for a self-paced job its
    // kept deadline (run at once when it passed while the process was down) or its pacing minimum.
    const firstDue = (now: number): number =>
      pacing === undefined
        ? nextFixedRun(job.createdAt, everyMs, now)
        : Math.max(now, job.nextRunAt ?? now + pacing.minMs)
    held.begin = () => {
      arm(job.id, firstDue(Date.now()), () => {
        if (pacing === undefined) fireFixed(job.id, everyMs, job.createdAt)
        else firePaced(job.id)
      })
    }
    intervals.set(job.id, held)
    // Like the SDK `Cron`'s timer, nothing fires before `start()`.
    if (started) {
      held.begin()
      held.begin = undefined
    }
    return { nextRunAt: firstDue(Date.now()) }
  }

  const register = async (job: ScheduledJob): Promise<{ nextRunAt?: number }> => {
    const everyMs = readEveryInterval(job.cron)
    if (everyMs !== undefined) return registerInterval(job, everyMs)
    if (job.pacing !== undefined) {
      throw new IntervalScheduleError(
        `job ${job.id}: a pacing needs an @every cron, not ${job.cron}`,
      )
    }
    const workflow = Workflow.create({ name: `scheduled-${job.id}` })
      .then(
        fn('fire', () => {
          // Not awaited: an overlapping tick must reach `fire` to be counted as skipped, and the
          // workflow's own single-flight lock would otherwise refuse it before our code sees it.
          void fire(job.id)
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
    sdkIds.set(job.id, created.id)
    return created.nextRunAt === undefined ? {} : { nextRunAt: created.nextRunAt }
  }

  const unregister = async (id: string): Promise<void> => {
    const interval = intervals.get(id)
    if (interval !== undefined) {
      clearTimeout(interval.timer)
      intervals.delete(id)
      choices.delete(id)
      return
    }
    const sdkId = sdkIds.get(id)
    if (sdkId === undefined) return
    // The mapping goes only once the SDK job is gone: a delete that throws leaves the job with its
    // timer handle, so a later cancel can still remove it (review finding #83).
    await Cron.delete(sdkId)
    sdkIds.delete(id)
  }

  const send = (job: ScheduledJob, text: string): Promise<boolean> =>
    sendOrReport(deliver, write, job, text)

  /** A stop, or a cancel of this job while it ran, wins: nothing is stored or sent after it (EC-1, EC-2). */
  const cancelledDuring = (id: string, signal: AbortSignal): boolean =>
    signal.aborted || stopped || (!transients.has(id) && store.get(id) === undefined)

  const runOnce = async (id: string, signal: AbortSignal): Promise<FireOutcome> => {
    const built = await promptOf(store, transients, id)
    if (built === undefined) return 'empty'
    const { job, prompt } = built
    const result = await runCaught(run, prompt, signal, job)
    if (cancelledDuring(id, signal)) return 'cancelled'
    if (!result.ok) {
      await send(job, `Scheduled job ${job.name ?? job.id} failed: ${result.error}`)
      return 'failed'
    }
    let text = result.text
    if (job.pacing !== undefined) {
      const read = readNextRunChoice(text)
      text = read.text
      choices.set(id, read.choice)
    }
    if (!(await remember(store, transients, id, text))) return 'cancelled'
    const answer = readScheduledAnswer(text)
    if (answer.kind === 'silent') return 'suppressed'
    return (await send(job, answer.text)) ? 'delivered' : 'undelivered'
  }

  const fire = (id: string): Promise<FireOutcome> => {
    if (stopped) return Promise.resolve('cancelled')
    if (inFlight.has(id)) {
      const count = (skips.get(id) ?? 0) + 1
      skips.set(id, count)
      write(skipLine(jobName(store, transients, id), count))
      return Promise.resolve('skipped')
    }
    const controller = new AbortController()
    const startedAt = Date.now()
    const done = runOnce(id, controller.signal)
      .catch((error: unknown) => {
        write(`scheduler: job ${id}: ${error instanceof Error ? error.message : String(error)}`)
        return 'failed' as const
      })
      .then((outcome) => {
        history.unshift({ jobId: id, startedAt, endedAt: Date.now(), outcome })
        history.length = Math.min(history.length, RUN_HISTORY_LIMIT)
        return outcome
      })
      .finally(() => inFlight.delete(id))
    inFlight.set(id, { controller, done })
    return done
  }

  return {
    async start() {
      // A start that arrives after `stop()` (a shutdown during the host's start) registers nothing.
      if (stopped) return
      for (const job of store.list()) {
        if (job.paused === true || sdkIds.has(job.id) || intervals.has(job.id)) continue
        // One job the SDK refuses (a hand-edited cron) is reported and skipped; the others still run.
        await register(job).catch((error: unknown) => {
          reportFailure(write, job, error)
        })
      }
      await Cron.start()
      started = true
      for (const held of intervals.values()) {
        held.begin?.()
        held.begin = undefined
      }
    },
    async stop() {
      stopped = true
      const running = [...inFlight.values()]
      for (const entry of running) entry.controller.abort()
      await Promise.all(running.map((entry) => entry.done))
      await Promise.all([...followUps])
      for (const id of [...sdkIds.keys(), ...intervals.keys()]) await unregister(id)
      transients.clear()
      // `Cron.stop()` is process-global: it clears every SDK timer, another scheduler's or the
      // consumer's own. Stop it only when no SDK job is left once this scheduler's are deleted.
      if ((await Cron.status()).jobCount === 0) await Cron.stop()
    },
    async add(job, transient) {
      if (job.paused === true && transient === undefined) {
        await store.put(job)
        return {}
      }
      const next = await register(job)
      if (transient !== undefined) {
        transients.set(job.id, { job, prompt: transient.prompt })
        return next
      }
      try {
        await store.put(job)
      } catch (error) {
        await unregister(job.id)
        throw error
      }
      return next
    },
    async cancel(id) {
      const held = store.get(id)
      await unregister(id)
      if (transients.delete(id)) return true
      return removeOrRestore(store, id, () =>
        held === undefined
          ? undefined
          : register(held).catch((error: unknown) => {
              reportFailure(write, held, error)
            }),
      )
    },
    list: () => store.list(),
    fire,
    skipped: (id) => skips.get(id) ?? 0,
    async pause(id) {
      const job = store.get(id)
      if (job === undefined) return false
      if (job.paused === true) return true
      await unregister(id)
      try {
        await store.put({ ...job, paused: true })
      } catch (error) {
        if (!stopped) await register(job)
        throw error
      }
      return true
    },
    async resume(id) {
      const job = store.get(id)
      if (job === undefined) return false
      if (job.paused !== true) return true
      const running: ScheduledJob = { ...job }
      delete running.paused
      if (!stopped) await register(running)
      try {
        await store.put(running)
      } catch (error) {
        await unregister(id)
        throw error
      }
      return true
    },
    async update(id, changes) {
      const job = store.get(id)
      if (job === undefined) return undefined
      const { timezone, ...rest } = changes
      const next: ScheduledJob = { ...job, ...rest }
      if (timezone === null) delete next.timezone
      else if (timezone !== undefined) next.timezone = timezone
      const live = job.paused !== true && !stopped
      if (live) await unregister(id)
      try {
        // A paused job's new schedule is checked the same way, then its timer is taken away again.
        if (!stopped) await register(next)
        if (!live) await unregister(id)
      } catch (error) {
        if (live)
          await register(job).catch((again: unknown) => {
            reportFailure(write, job, again)
          })
        throw error
      }
      try {
        await store.put(next)
      } catch (error) {
        if (live) {
          await unregister(id)
          await register(job).catch((again: unknown) => {
            reportFailure(write, job, again)
          })
        }
        throw error
      }
      return next
    },
    runs: (id) => (id === undefined ? [...history] : history.filter((run) => run.jobId === id)),
  }
}

/** The first run of a fixed `@every` job after `now`, on the grid that starts at `anchor`. */
function nextFixedRun(anchor: number, everyMs: number, now: number): number {
  if (anchor > now) return anchor
  return anchor + (Math.floor((now - anchor) / everyMs) + 1) * everyMs
}

function pacedReason(delay: PacedDelay, choice: NextRunChoice, outcome: FireOutcome): string {
  if (outcome === 'failed') return 'the run failed, so the default delay'
  switch (delay.reason) {
    case 'chosen':
      return 'chosen by the run'
    case 'raised-to-min':
      return `the run asked for ${choice.kind === 'delay' ? formatScheduleDuration(choice.ms) : '?'}, raised to the minimum`
    case 'lowered-to-max':
      return `the run asked for ${choice.kind === 'delay' ? formatScheduleDuration(choice.ms) : '?'}, lowered to the maximum`
    case 'default-invalid':
      return `the run's choice ${JSON.stringify(choice.kind === 'invalid' ? choice.text : '')} is not a duration, so the default delay`
    case 'default-none':
      return 'the run picked no delay, so the default delay'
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
      prompt: withPacing(transient.job, buildScheduledPrompt(task, transient.previousOutput)),
    }
  }
  const job = store.get(id)
  if (job === undefined) return undefined
  return { job, prompt: withPacing(job, buildScheduledPrompt(job.prompt, job.previousOutput)) }
}

/** A self-paced job's prompt also says how to pick the next delay. */
function withPacing(job: ScheduledJob, prompt: string): string {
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
