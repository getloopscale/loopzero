// The jobs this scheduler keeps on its own timers instead of the SDK `Cron`: `@every` steps, self-paced
// jobs (OC-105) and `@at` jobs that run once (getloopscale/loopzero#53).
import {
  assertPacing,
  formatScheduleDuration,
  IntervalScheduleError,
  type NextRunChoice,
  type PacedDelay,
  resolvePacedDelay,
  type SchedulePacing,
} from './interval-schedule.js'
import type { JobStore, ScheduledJob } from './job-store.js'
import type { FireOutcome } from './scheduler.js'

/** The longest wait one `setTimeout` takes; a later run is reached by waiting again. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** An `@every` or `@at` job held on this scheduler's own timer. */
export interface IntervalJob {
  /** The step of an `@every` job; `0` for an `@at` job, which runs once. */
  everyMs: number
  pacing?: SchedulePacing
  timer?: NodeJS.Timeout
  /** Arms the job's first timer; held until `start()` when the job was added before it. */
  begin?: () => void
}

/** What the timers read of the scheduler; `stopped` and `started` are read live. */
export interface TimerState {
  readonly store: JobStore
  readonly write: (line: string) => void
  readonly intervals: Map<string, IntervalJob>
  /** The delay the last run of a self-paced job picked, read once its timer's fire settles. */
  readonly choices: Map<string, NextRunChoice>
  readonly followUps: Set<Promise<void>>
  readonly inFlight: ReadonlyMap<string, { readonly done: Promise<FireOutcome> }>
  readonly fire: (id: string) => Promise<FireOutcome>
  readonly nameOf: (id: string) => string
  readonly stopped: boolean
  readonly started: boolean
}

/** Wake at `due`, in steps no longer than one timer takes, then run `onDue` once. */
function arm(s: TimerState, id: string, due: number, onDue: () => void): void {
  const held = s.intervals.get(id)
  if (held === undefined) return
  const handle = setTimeout(
    () => {
      if (s.intervals.get(id)?.timer !== handle) return
      held.timer = undefined
      if (Date.now() < due) arm(s, id, due, onDue)
      else onDue()
    },
    Math.min(Math.max(0, due - Date.now()), MAX_TIMER_MS),
  )
  held.timer = handle
}

/** Tracked so `stop()` waits for the work after a fire too, and nothing touches the store after it. */
function track(s: TimerState, followUp: Promise<void>): void {
  s.followUps.add(followUp)
  void followUp.finally(() => s.followUps.delete(followUp))
}

function fireFixed(s: TimerState, id: string, everyMs: number, anchor: number): void {
  // The next tick is armed before this one runs, so a slow run is counted as skipped, as a cron
  // job's overlapping tick is, and the steps stay on the same grid.
  arm(s, id, nextFixedRun(anchor, everyMs, Date.now()), () => {
    fireFixed(s, id, everyMs, anchor)
  })
  void s.fire(id)
}

async function afterPacedFire(s: TimerState, id: string, outcome: FireOutcome): Promise<void> {
  // A skipped tick found a manual fire running: its choice is the one to follow once it ends.
  if (outcome === 'skipped') await s.inFlight.get(id)?.done
  const held = s.intervals.get(id)
  if (outcome === 'cancelled' || held?.pacing === undefined) return
  const choice = s.choices.get(id) ?? { kind: 'none' }
  s.choices.delete(id)
  const delay = resolvePacedDelay(
    outcome === 'failed' ? { kind: 'none' } : choice,
    held.pacing,
    held.everyMs,
  )
  const at = Date.now() + delay.ms
  const name = s.nameOf(id)
  // A run that ended before a stop keeps its choice for the next start; only the timer is left out.
  if (!s.stopped)
    arm(s, id, at, () => {
      firePaced(s, id)
    })
  s.write(
    `scheduler: job ${name}: next run in ${formatScheduleDuration(delay.ms)} (${pacedReason(delay, choice, outcome)})`,
  )
  if (s.store.get(id) === undefined || s.store.setNextRunAt === undefined) return
  await s.store.setNextRunAt(id, at).catch((error: unknown) => {
    s.write(
      `scheduler: job ${name}: the next run was not kept, so a restart starts it again from its pacing minimum: ${error instanceof Error ? error.message : String(error)}`,
    )
  })
}

function firePaced(s: TimerState, id: string): void {
  track(
    s,
    s.fire(id).then((outcome) => afterPacedFire(s, id, outcome)),
  )
}

/** After its one run, an `@at` job leaves the store, so neither a restart nor a list shows it again. */
async function afterOnceFire(s: TimerState, id: string, outcome: FireOutcome): Promise<void> {
  // A skipped fire found a manual fire running: that run is the job's one run.
  if (outcome === 'skipped') await s.inFlight.get(id)?.done
  if (s.stopped && outcome === 'cancelled') return
  s.intervals.delete(id)
  if (s.store.get(id) === undefined) return
  await s.store.remove(id).catch((error: unknown) => {
    s.write(
      `scheduler: job ${s.nameOf(id)}: it ran once but stays stored, so a restart runs it again: ${error instanceof Error ? error.message : String(error)}`,
    )
  })
}

/** Hold `held` for `job`; like the SDK `Cron`'s timer, nothing fires before `start()`. */
function hold(s: TimerState, id: string, held: IntervalJob): void {
  s.intervals.set(id, held)
  if (s.started) {
    held.begin?.()
    held.begin = undefined
  }
}

export function registerInterval(
  s: TimerState,
  job: ScheduledJob,
  everyMs: number,
): { nextRunAt: number } {
  if (job.timezone !== undefined) {
    throw new IntervalScheduleError(`${job.cron}: an @every job takes no timezone`)
  }
  if (job.pacing !== undefined) assertPacing(job.pacing)
  const { pacing } = job
  const held: IntervalJob = pacing === undefined ? { everyMs } : { everyMs, pacing: { ...pacing } }
  // The first run, from a given moment: the next step of the grid, or for a self-paced job its
  // kept deadline (run at once when it passed while the process was down) or its pacing minimum.
  const firstDue = (now: number): number =>
    pacing === undefined
      ? nextFixedRun(job.createdAt, everyMs, now)
      : Math.max(now, job.nextRunAt ?? now + pacing.minMs)
  held.begin = () => {
    arm(s, job.id, firstDue(Date.now()), () => {
      if (pacing === undefined) fireFixed(s, job.id, everyMs, job.createdAt)
      else firePaced(s, job.id)
    })
  }
  hold(s, job.id, held)
  return { nextRunAt: firstDue(Date.now()) }
}

export function registerOnce(
  s: TimerState,
  job: ScheduledJob,
  runAt: number,
): { nextRunAt: number } {
  if (job.timezone !== undefined) {
    throw new IntervalScheduleError(
      `${job.cron}: an @at job takes no timezone; the instant names its offset`,
    )
  }
  if (job.pacing !== undefined) {
    throw new IntervalScheduleError(`job ${job.id}: a pacing needs an @every cron, not ${job.cron}`)
  }
  const held: IntervalJob = { everyMs: 0 }
  // An instant that passed while the host was down runs at start.
  held.begin = () => {
    arm(s, job.id, Math.max(Date.now(), runAt), () => {
      track(
        s,
        s.fire(job.id).then((outcome) => afterOnceFire(s, job.id, outcome)),
      )
    })
  }
  hold(s, job.id, held)
  return { nextRunAt: Math.max(Date.now(), runAt) }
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
