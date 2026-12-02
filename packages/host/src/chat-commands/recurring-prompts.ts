import { randomBytes } from 'node:crypto'

import { HostError } from '../host-error.js'

/** A recurring prompt could not be started, or a `/loop` command could not be read. */
export class RecurringPromptError extends HostError {
  constructor(code: 'invalid_interval' | 'invalid_pacing' | 'usage' | 'too_many', message: string) {
    super(code, message)
    this.name = 'RecurringPromptError'
  }
}

/**
 * How often a recurring prompt runs, as a person wrote it and as the scheduler keeps it: a cron
 * expression when one repeats the interval evenly (`*\/5 * * * *`), otherwise the scheduler's
 * `@every <duration>` shorthand (`@every 30s`, `@every 7m`).
 */
export interface RecurringInterval {
  /** The interval as written, normalised: `30s`, `5m`, `2h`, `1d`. */
  readonly label: string
  readonly cron: string
  /** The interval in minutes; a fraction below one minute (`0.5` for `30s`). */
  readonly minutes: number
  readonly milliseconds: number
}

/** The shortest interval `/loop` keeps, as OpenClaw's: thirty seconds. */
export const MIN_LOOP_INTERVAL_MS = 30_000
/** The longest interval `/loop` keeps: seven days. */
export const MAX_LOOP_INTERVAL_MS = 7 * 24 * 60 * 60_000

/**
 * The intervals a cron expression repeats evenly: a step that does not divide its unit (`*\/7`
 * minutes) would fire at :56 and again at :00, which is not "every 7 minutes".
 */
const MINUTE_STEPS = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30] as const
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
/** Every unit name a duration may use, by its size. */
const UNIT_MS: ReadonlyMap<string, number> = new Map(
  (
    [
      [SECOND_MS, ['s', 'sec', 'secs', 'second', 'seconds']],
      [MINUTE_MS, ['m', 'min', 'mins', 'minute', 'minutes']],
      [HOUR_MS, ['h', 'hr', 'hrs', 'hour', 'hours']],
      [DAY_MS, ['d', 'day', 'days']],
    ] as const
  ).flatMap(([size, names]) => names.map((name) => [name, size] as const)),
)

/** A number and a unit: `30s`, `45 seconds`, `5m`, `2hours`, `1d`. */
const DURATION = /^(\d+)\s*([a-z]+)$/i

/** The duration `text` names in milliseconds, or `undefined` when it is not a number and a unit. */
function readDuration(text: string): number | undefined {
  const match = DURATION.exec(text.trim())
  if (match === null) return undefined
  const unitMs = UNIT_MS.get(match[2].toLowerCase())
  return unitMs === undefined ? undefined : Number(match[1]) * unitMs
}

/** Write `ms` in the largest unit that holds it exactly: `30s`, `7m`, `2h`, `1d`, `90s`. */
function formatDuration(ms: number): string {
  for (const [unit, size] of [
    ['d', DAY_MS],
    ['h', HOUR_MS],
    ['m', MINUTE_MS],
  ] as const) {
    if (ms >= size && ms % size === 0) return `${String(ms / size)}${unit}`
  }
  return `${String(Math.ceil(ms / SECOND_MS))}s`
}

/** The cron expression that repeats `ms` evenly, or `undefined` when none does. */
function evenCron(ms: number): string | undefined {
  const minutes = ms / MINUTE_MS
  if ((MINUTE_STEPS as readonly number[]).includes(minutes))
    return minutes === 1 ? '* * * * *' : `*/${String(minutes)} * * * *`
  const hours = ms / HOUR_MS
  if ((HOUR_STEPS as readonly number[]).includes(hours))
    return hours === 1 ? '0 * * * *' : `0 */${String(hours)} * * *`
  return ms === DAY_MS ? '0 0 * * *' : undefined
}

/**
 * Read an interval such as `30s`, `5m`, `7m`, `2h` or `1d` (also `45sec`, `30min`, `1hour`,
 * `1day`), from thirty seconds to seven days. An interval a cron expression repeats evenly keeps
 * that cron, so it fires on the clock's marks (every 5m at :00, :05, ...); any other one becomes
 * the scheduler's `@every <duration>`, measured from the loop's start. Anything else is a
 * `RecurringPromptError` (`invalid_interval`).
 */
export function parseRecurringInterval(text: string): RecurringInterval {
  const ms = readDuration(text)
  if (ms === undefined || ms < MIN_LOOP_INTERVAL_MS || ms > MAX_LOOP_INTERVAL_MS) {
    throw new RecurringPromptError(
      'invalid_interval',
      `"${text.trim()}" is not an interval a recurring prompt can keep; use a number and a unit from 30s to 7d, such as 30s, 5m, 2h or 1d`,
    )
  }
  const label = formatDuration(ms)
  return {
    label,
    cron: evenCron(ms) ?? `@every ${label}`,
    minutes: ms / MINUTE_MS,
    milliseconds: ms,
  }
}

/**
 * The delay bounds of a self-paced loop. Each run picks the delay before the next one within
 * `[minMs, maxMs]`; `defaultMs` is the delay when it picks none, and `minMs` is the wait before the
 * first run.
 */
export interface SelfPacedLoopSettings {
  readonly minMs: number
  readonly maxMs: number
  readonly defaultMs: number
}

/** OpenClaw's self-paced loop: from one minute to one hour, fifteen minutes when a run picks none. */
export const SELF_PACED_LOOP_DEFAULTS: SelfPacedLoopSettings = {
  minMs: MINUTE_MS,
  maxMs: HOUR_MS,
  defaultMs: 15 * MINUTE_MS,
}

function resolvePacing(over: Partial<SelfPacedLoopSettings> | undefined): SelfPacedLoopSettings {
  const settings = { ...SELF_PACED_LOOP_DEFAULTS, ...over }
  const { minMs, maxMs, defaultMs } = settings
  const whole = (ms: number): boolean =>
    Number.isSafeInteger(ms) && ms >= SECOND_MS && ms % SECOND_MS === 0
  if (!whole(minMs) || !whole(maxMs) || !whole(defaultMs) || minMs > maxMs) {
    throw new RecurringPromptError(
      'invalid_pacing',
      `a self-paced loop needs whole seconds of at least 1s with minMs <= maxMs; got minMs ${String(minMs)}, maxMs ${String(maxMs)}, defaultMs ${String(defaultMs)}`,
    )
  }
  return settings
}

/** What a `/loop` command asks for. */
export type LoopCommand =
  | { readonly kind: 'start'; readonly interval: RecurringInterval; readonly prompt: string }
  | { readonly kind: 'start-self-paced'; readonly prompt: string }
  | { readonly kind: 'stop'; readonly id: string }
  | { readonly kind: 'stop-all' }
  | { readonly kind: 'list' }
  | { readonly kind: 'help' }

/** The usage line of `/loop`. */
export const LOOP_USAGE =
  'Usage: /loop [interval] <prompt> (an interval from 30s to 7d; without one the loop paces itself between 1m and 1h) | /loop status | /loop stop [<id>|all] (a bare stop ends every loop of this chat)'

/**
 * Read the argument of a `/loop` command: `<interval> <prompt>`, a prompt alone (a self-paced loop,
 * as OpenClaw's `/loop` without an interval), `status` or `list` (or nothing), `stop <id>`,
 * `stop all` or a bare `stop` (every loop of the chat, as OpenClaw's `/loop stop` without a name),
 * and `help`. A first word that is a number and a unit is the interval; one outside 30s to 7d is
 * `invalid_interval`, never read as the prompt. An interval with no prompt, or a stop with more than
 * one id, is a `RecurringPromptError` (`usage`) carrying `LOOP_USAGE`.
 */
export function parseLoopCommand(arg: string): LoopCommand {
  const text = arg.trim()
  const lowered = text.toLowerCase()
  if (text === '' || lowered === 'list' || lowered === 'status') return { kind: 'list' }
  if (lowered === 'help') return { kind: 'help' }
  const [first = '', ...rest] = text.split(/\s+/)
  if (first.toLowerCase() === 'stop') {
    if (rest.length === 0) return { kind: 'stop-all' }
    const id = rest.join(' ')
    if (rest.length !== 1) throw new RecurringPromptError('usage', LOOP_USAGE)
    return id.toLowerCase() === 'all' ? { kind: 'stop-all' } : { kind: 'stop', id }
  }
  if (readDuration(first) === undefined) return { kind: 'start-self-paced', prompt: text }
  const prompt = text.slice(first.length).trim()
  if (prompt === '') throw new RecurringPromptError('usage', LOOP_USAGE)
  return { kind: 'start', interval: parseRecurringInterval(first), prompt }
}

/** Where a recurring prompt's answers go: one chat of one platform. */
export interface ChatTarget {
  readonly platform: string
  readonly channelId: string
}

/** A job as the scheduler keeps it; `loopzero-agents`' `ScheduledJob` has this shape. */
export interface RecurringPromptJob {
  readonly id: string
  readonly name?: string
  /** A cron expression, or `@every <duration>` for an interval no cron repeats evenly. */
  readonly cron: string
  readonly prompt: string
  readonly target: ChatTarget
  /** Present on a self-paced loop: the bounds its runs pick the next delay within. */
  readonly pacing?: { readonly minMs: number; readonly maxMs: number }
  /** A self-paced loop's next run (Unix ms), as the scheduler keeps it. */
  readonly nextRunAt?: number
  readonly createdAt: number
}

/**
 * The scheduler the recurring prompts run on. `loopzero-agents`' `createScheduler` returns one:
 * `add` registers and stores a durable job, `cancel` removes it, `list` reads the stored ones.
 */
export interface RecurringPromptScheduler {
  add(job: RecurringPromptJob): Promise<{ nextRunAt?: number }>
  cancel(id: string): Promise<boolean>
  list(): readonly RecurringPromptJob[]
}

/** One running recurring prompt of a chat. */
export interface ChatLoop {
  readonly id: string
  /** `5m`, `30s`, or `self-paced` for a loop whose runs pick the next delay. */
  readonly interval: string
  readonly prompt: string
  readonly createdAt: number
  /** A self-paced loop's next run (Unix ms), once a run has picked it. */
  readonly nextRunAt?: number
}

export interface ChatLoops {
  /** Start `prompt` every `interval` in the chat `target`; `too_many` past the chat's limit. */
  start(
    target: ChatTarget,
    interval: RecurringInterval,
    prompt: string,
  ): Promise<{ readonly id: string; readonly nextRunAt?: number }>
  /**
   * Start `prompt` in the chat `target` as a self-paced loop: its first run comes after the
   * pacing minimum, and each run picks the delay before the next one within the pacing (the
   * default delay when it picks none). `too_many` past the chat's limit.
   */
  startSelfPaced(
    target: ChatTarget,
    prompt: string,
  ): Promise<{ readonly id: string; readonly nextRunAt?: number }>
  /** The bounds a self-paced loop of these loops keeps. */
  readonly pacing: SelfPacedLoopSettings
  /** Stop one of this chat's loops; `false` when the chat has no loop with that id. */
  stop(target: ChatTarget, id: string): Promise<boolean>
  /** Stop every loop of this chat; resolves to how many were stopped. */
  stopAll(target: ChatTarget): Promise<number>
  /** This chat's loops, oldest first. */
  list(target: ChatTarget): readonly ChatLoop[]
}

export interface ChatLoopsOptions {
  readonly scheduler: RecurringPromptScheduler
  /** The most loops one chat may run at once. Default: 10. */
  readonly maxPerChat?: number
  readonly clock?: () => number
  /**
   * Bounds for self-paced loops, over `SELF_PACED_LOOP_DEFAULTS` (1m to 1h, 15m when a run picks
   * none). Bounds that are not whole seconds of at least 1s, or a minimum over the maximum, raise
   * `RecurringPromptError` (`invalid_pacing`) here.
   */
  readonly pacing?: Partial<SelfPacedLoopSettings>
}

const LOOP_ID_PREFIX = 'loop-'
const LOOP_NAME_PREFIX = 'loop '
const SELF_PACED_LABEL = 'self-paced'

const sameChat = (job: RecurringPromptJob, target: ChatTarget): boolean =>
  job.target.platform === target.platform && job.target.channelId === target.channelId

/**
 * Recurring prompts per chat (`/loop`), on an app's durable scheduler: each loop is one stored
 * job whose answer is delivered to the chat that started it, so loops survive a restart the way
 * the scheduler's other jobs do. A chat sees and stops only its own loops.
 */
export function createChatLoops(options: ChatLoopsOptions): ChatLoops {
  const { scheduler } = options
  const maxPerChat = options.maxPerChat ?? 10
  const clock = options.clock ?? Date.now
  const pacing = resolvePacing(options.pacing)
  const ofChat = (target: ChatTarget): RecurringPromptJob[] =>
    scheduler
      .list()
      .filter((job) => job.id.startsWith(LOOP_ID_PREFIX) && sameChat(job, target))
      .sort((a, b) => a.createdAt - b.createdAt)
  const add = async (
    target: ChatTarget,
    prompt: string,
    schedule: Pick<RecurringPromptJob, 'cron' | 'pacing'>,
    label: string,
  ): Promise<{ readonly id: string; readonly nextRunAt?: number }> => {
    if (prompt.trim() === '') throw new RecurringPromptError('usage', LOOP_USAGE)
    if (ofChat(target).length >= maxPerChat) {
      throw new RecurringPromptError(
        'too_many',
        `this chat already runs ${String(maxPerChat)} loops; stop one first`,
      )
    }
    const id = `${LOOP_ID_PREFIX}${randomBytes(3).toString('hex')}`
    const added = await scheduler.add({
      id,
      name: `${LOOP_NAME_PREFIX}${label}`,
      ...schedule,
      prompt: prompt.trim(),
      target: { platform: target.platform, channelId: target.channelId },
      createdAt: clock(),
    })
    return added.nextRunAt === undefined ? { id } : { id, nextRunAt: added.nextRunAt }
  }
  return {
    pacing,
    start: (target, interval, prompt) =>
      add(target, prompt, { cron: interval.cron }, interval.label),
    startSelfPaced: (target, prompt) =>
      add(
        target,
        prompt,
        {
          cron: `@every ${formatDuration(pacing.defaultMs)}`,
          pacing: { minMs: pacing.minMs, maxMs: pacing.maxMs },
        },
        SELF_PACED_LABEL,
      ),
    async stop(target, id) {
      if (!ofChat(target).some((job) => job.id === id)) return false
      return scheduler.cancel(id)
    },
    async stopAll(target) {
      let stopped = 0
      for (const job of ofChat(target)) if (await scheduler.cancel(job.id)) stopped += 1
      return stopped
    },
    list(target) {
      return ofChat(target).map((job) => ({
        id: job.id,
        interval:
          job.name?.startsWith(LOOP_NAME_PREFIX) === true
            ? job.name.slice(LOOP_NAME_PREFIX.length)
            : job.cron,
        prompt: job.prompt,
        createdAt: job.createdAt,
        ...(job.nextRunAt === undefined ? {} : { nextRunAt: job.nextRunAt }),
      }))
    },
  }
}
