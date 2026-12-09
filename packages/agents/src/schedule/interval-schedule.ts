// OC-105 — jobs that repeat on an interval instead of a cron expression: fixed steps the SDK `Cron`
// cannot express (thirty seconds, seven minutes) and self-paced jobs, whose run picks the delay
// before the next one. The SDK `Cron` keeps minute resolution, so the scheduler keeps these on its
// own timers; this file holds the parsing and the pacing rules, apart from the timers.
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** The cron shorthand of an interval job: `@every 30s`, `@every 7m`, `@every 2h`, `@every 1d`. */
export const EVERY_PREFIX = '@every '

/** The shortest interval the scheduler keeps, so no job turns into a busy loop: one second. */
export const MIN_SCHEDULE_INTERVAL_MS = 1000

/**
 * The delay bounds of a self-paced job, in milliseconds. `minMs` is also the delay before its first
 * run; a run's choice is clamped to `[minMs, maxMs]`.
 */
export interface SchedulePacing {
  minMs: number
  maxMs: number
}

/**
 * An interval, a pacing or a run's choice of delay that cannot be read. Not retryable: the same
 * text is refused the same way.
 */
export class IntervalScheduleError extends LoopZeroAgentError {
  override readonly name = 'IntervalScheduleError'

  constructor(detail: string) {
    super(detail, { code: 'SCHEDULE_INTERVAL_INVALID', isRetryable: false })
  }
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Every unit name a duration may use, by its size. */
const UNIT_MS: ReadonlyMap<string, number> = new Map(
  (
    [
      [SECOND, ['s', 'sec', 'secs', 'second', 'seconds']],
      [MINUTE, ['m', 'min', 'mins', 'minute', 'minutes']],
      [HOUR, ['h', 'hr', 'hrs', 'hour', 'hours']],
      [DAY, ['d', 'day', 'days']],
    ] as const
  ).flatMap(([size, names]) => names.map((name) => [name, size] as const)),
)

const DURATION = /^(\d+)\s*([a-z]+)$/i

/**
 * Read a duration such as `30s`, `5m`, `2h` or `1d` (also `45sec`, `10 minutes`, `1hour`, `2days`)
 * as milliseconds. One number and one unit; anything else, or zero, is an
 * {@link IntervalScheduleError}.
 */
export function parseScheduleDuration(text: string): number {
  const match = DURATION.exec(text.trim())
  const amount = match === null ? Number.NaN : Number(match[1])
  const unitMs = match === null ? undefined : UNIT_MS.get(match[2].toLowerCase())
  if (unitMs === undefined || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new IntervalScheduleError(
      `"${text.trim()}" is not a duration; write a number and a unit, such as 30s, 5m, 2h or 1d`,
    )
  }
  return amount * unitMs
}

/**
 * Write `ms` in the largest unit that holds it exactly: `30s`, `7m`, `2h`, `1d`, `90s`. Below a
 * second it is rounded up to `1s`.
 */
export function formatScheduleDuration(ms: number): string {
  for (const [unit, size] of [
    ['d', DAY],
    ['h', HOUR],
    ['m', MINUTE],
  ] as const) {
    if (ms >= size && ms % size === 0) return `${String(ms / size)}${unit}`
  }
  return `${String(Math.max(1, Math.ceil(ms / SECOND)))}s`
}

/** The cron shorthand that repeats every `ms`: `everyShorthand(30_000)` is `@every 30s`. */
export function everyShorthand(ms: number): string {
  return `${EVERY_PREFIX}${formatScheduleDuration(ms)}`
}

/**
 * The interval of an `@every <duration>` shorthand in milliseconds, or `undefined` for anything
 * else (a cron expression). An `@every` with an unreadable duration, or one under
 * {@link MIN_SCHEDULE_INTERVAL_MS}, is an {@link IntervalScheduleError}.
 */
export function readEveryInterval(cron: string): number | undefined {
  const text = cron.trim()
  if (!text.toLowerCase().startsWith(EVERY_PREFIX.trim())) return undefined
  const ms = parseScheduleDuration(text.slice(EVERY_PREFIX.trim().length))
  if (ms < MIN_SCHEDULE_INTERVAL_MS) {
    throw new IntervalScheduleError(`${text}: the shortest interval is 1s`)
  }
  return ms
}

/** Refuse a pacing whose bounds are not whole positive milliseconds with `minMs <= maxMs`. */
export function assertPacing(pacing: SchedulePacing): void {
  const { minMs, maxMs } = pacing
  if (!Number.isSafeInteger(minMs) || minMs < MIN_SCHEDULE_INTERVAL_MS) {
    throw new IntervalScheduleError(
      `pacing minMs must be a whole number of milliseconds of at least ${String(MIN_SCHEDULE_INTERVAL_MS)}, got ${String(minMs)}`,
    )
  }
  if (!Number.isSafeInteger(maxMs) || maxMs < minMs) {
    throw new IntervalScheduleError(
      `pacing maxMs must be a whole number of milliseconds not below minMs (${String(minMs)}), got ${String(maxMs)}`,
    )
  }
}

/**
 * The token a self-paced run ends its answer with to pick the delay before the next run:
 * `[NEXT 20m]`. It is removed before the answer is delivered.
 */
export const NEXT_RUN_TOKEN = 'NEXT'

const NEXT_PATTERN = /\[NEXT\b([^\]]*)\]/gi

/** What a self-paced run asked for: a delay, nothing, or something that is not a duration. */
export type NextRunChoice =
  | { kind: 'none' }
  | { kind: 'delay'; ms: number }
  | { kind: 'invalid'; text: string }

/**
 * Split a self-paced run's answer into the text to deliver and the delay it chose. Every
 * `[NEXT ...]` token is removed from the text; the last one is the choice.
 */
export function readNextRunChoice(answer: string): { text: string; choice: NextRunChoice } {
  const found = [...answer.matchAll(NEXT_PATTERN)]
  const text = answer.replace(NEXT_PATTERN, '').trim()
  const last = found.at(-1)
  if (last === undefined) return { text, choice: { kind: 'none' } }
  const raw = last[1].trim()
  try {
    return { text, choice: { kind: 'delay', ms: parseScheduleDuration(raw) } }
  } catch (error) {
    if (error instanceof IntervalScheduleError)
      return { text, choice: { kind: 'invalid', text: raw } }
    throw error
  }
}

/** The delay a self-paced job waits before its next run, and why. */
export interface PacedDelay {
  ms: number
  reason: 'chosen' | 'raised-to-min' | 'lowered-to-max' | 'default-none' | 'default-invalid'
}

/**
 * Turn a run's choice into the next delay: a chosen delay is clamped to the pacing bounds; no
 * choice, or one that is not a duration, falls back to `defaultMs` (itself clamped), so a loop never
 * stops or spins because its run did not pick.
 */
export function resolvePacedDelay(
  choice: NextRunChoice,
  pacing: SchedulePacing,
  defaultMs: number,
): PacedDelay {
  const clamp = (ms: number): number => Math.min(pacing.maxMs, Math.max(pacing.minMs, ms))
  if (choice.kind === 'none') return { ms: clamp(defaultMs), reason: 'default-none' }
  if (choice.kind === 'invalid') return { ms: clamp(defaultMs), reason: 'default-invalid' }
  if (choice.ms < pacing.minMs) return { ms: pacing.minMs, reason: 'raised-to-min' }
  if (choice.ms > pacing.maxMs) return { ms: pacing.maxMs, reason: 'lowered-to-max' }
  return { ms: choice.ms, reason: 'chosen' }
}

/**
 * What a self-paced run is told about picking its next delay. Appended to the scheduled prompt.
 */
export function pacingInstruction(pacing: SchedulePacing, defaultMs: number): string {
  const min = formatScheduleDuration(pacing.minMs)
  const max = formatScheduleDuration(pacing.maxMs)
  return [
    `This task runs again after a delay you pick. End your answer with [${NEXT_RUN_TOKEN} <delay>], such as [${NEXT_RUN_TOKEN} 10m], with a delay from ${min} to ${max}.`,
    `Pick a short delay while things are changing and back off toward ${max} while they are quiet.`,
    `The token is removed before your answer is sent, and it may follow [SILENT] when nothing is worth sending. Without it the next run comes after ${formatScheduleDuration(defaultMs)}.`,
  ].join('\n')
}

/** The cron shorthand of a job that runs once, at an instant: `@at 2026-12-09T12:00:00Z`. */
export const AT_PREFIX = '@at '

/** An ISO 8601 instant that names its offset (`Z` or `+hh:mm`), so no host's zone decides it. */
const INSTANT_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const INSTANT_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/i

/**
 * The instant (Unix ms) of an `@at <ISO 8601 instant>` shorthand, or `undefined` for anything else.
 * An `@at` whose instant has no offset, or does not parse, is an {@link IntervalScheduleError}.
 */
export function readRunAt(cron: string): number | undefined {
  const text = cron.trim()
  if (!text.toLowerCase().startsWith(AT_PREFIX.trim())) return undefined
  const instant = text.slice(AT_PREFIX.trim().length).trim()
  const named = INSTANT_START.test(instant) && INSTANT_OFFSET.test(instant)
  const at = named ? Date.parse(instant) : Number.NaN
  if (Number.isNaN(at)) {
    throw new IntervalScheduleError(
      `${text}: write an ISO 8601 instant with its offset, such as @at 2026-12-09T09:00:00-03:00`,
    )
  }
  return at
}

/** The shorthand of a job that runs once at `ms`, written in UTC. */
export function atShorthand(ms: number): string {
  return `${AT_PREFIX}${new Date(ms).toISOString()}`
}
