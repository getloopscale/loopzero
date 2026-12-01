import { TeamReportError } from './report-error.js'

/** The calendar periods a report covers. Windows are always UTC. */
export type ReportPeriodKind = 'daily' | 'weekly' | 'monthly'

/** One report's window: `[start, end)`, UTC. */
export interface ReportPeriod {
  /** A calendar period, or `rolling` for the last N days up to a moment. */
  readonly kind: ReportPeriodKind | 'rolling'
  /** `2026-11-30` (daily), `2026-W48` (ISO week), `2026-11` (monthly), `last-3-days-2026-11-30T08:00Z` (rolling). */
  readonly key: string
  readonly start: Date
  /** Exclusive. */
  readonly end: Date
  /** Whether the window had not ended when the period was taken (today's report). */
  readonly partial: boolean
}

const DAY_MS = 86_400_000
const KINDS: readonly ReportPeriodKind[] = ['daily', 'weekly', 'monthly']

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

const dayKey = (date: Date): string =>
  `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`

const startOfDay = (at: Date): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))

/** Monday 00:00 UTC of the ISO week holding `at`. */
const startOfIsoWeek = (at: Date): Date => {
  const day = startOfDay(at)
  const weekday = (day.getUTCDay() + 6) % 7
  return new Date(day.getTime() - weekday * DAY_MS)
}

/** `2026-W48`: the ISO week-year (the year of the week's Thursday) and week number. */
function isoWeekKey(monday: Date): string {
  const thursday = new Date(monday.getTime() + 3 * DAY_MS)
  const year = thursday.getUTCFullYear()
  const firstThursday = new Date(Date.UTC(year, 0, 4))
  const firstMonday = startOfIsoWeek(firstThursday)
  const week = Math.round((monday.getTime() - firstMonday.getTime()) / (7 * DAY_MS)) + 1
  return `${String(year)}-W${pad(week)}`
}

function checkDate(at: Date, name: string): void {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new TeamReportError('invalid_period', `${name} must be a valid Date`)
  }
}

/** `daily`, `weekly` or `monthly` from a setting, or a `TeamReportError` naming the choices. */
export function parseReportPeriodKind(value: string): ReportPeriodKind {
  const kind = value.trim().toLowerCase()
  if (!(KINDS as readonly string[]).includes(kind)) {
    throw new TeamReportError(
      'invalid_period',
      `a report period is daily, weekly or monthly, got ${JSON.stringify(value)}`,
    )
  }
  return kind as ReportPeriodKind
}

/**
 * The `kind` period holding `at`: its day, its ISO week (Monday first) or its month, UTC. It is
 * `partial` when it has not ended by `now` (default: the current time).
 */
export function reportPeriodContaining(
  kind: ReportPeriodKind,
  at: Date,
  now: Date = new Date(),
): ReportPeriod {
  checkDate(at, 'at')
  checkDate(now, 'now')
  let start: Date
  let end: Date
  let key: string
  // Compared as `unknown`: a JavaScript caller can pass any value, and the last branch refuses it.
  const requested: unknown = kind
  if (requested === 'daily') {
    start = startOfDay(at)
    end = new Date(start.getTime() + DAY_MS)
    key = dayKey(start)
  } else if (requested === 'weekly') {
    start = startOfIsoWeek(at)
    end = new Date(start.getTime() + 7 * DAY_MS)
    key = isoWeekKey(start)
  } else if (requested === 'monthly') {
    start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))
    end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))
    key = `${String(start.getUTCFullYear())}-${pad(start.getUTCMonth() + 1)}`
  } else {
    throw new TeamReportError(
      'invalid_period',
      `a report period is daily, weekly or monthly, got ${JSON.stringify(requested)}`,
    )
  }
  return { kind, key, start, end, partial: end.getTime() > now.getTime() }
}

/** The last `kind` period that had ended by `now`: yesterday, last week, last month. */
export function closedReportPeriod(kind: ReportPeriodKind, now: Date = new Date()): ReportPeriod {
  checkDate(now, 'now')
  const current = reportPeriodContaining(kind, now, now)
  return reportPeriodContaining(kind, new Date(current.start.getTime() - 1), now)
}

/** The `days` days up to `now`: `[now - days, now)`. Whole days, 1 to 366. */
export function rollingReportPeriod(days: number, now: Date = new Date()): ReportPeriod {
  checkDate(now, 'now')
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    throw new TeamReportError(
      'invalid_period',
      `a rolling period is 1 to 366 whole days, got ${String(days)}`,
    )
  }
  const minute = now.toISOString().slice(0, 16)
  return {
    kind: 'rolling',
    key: `last-${String(days)}-day${days === 1 ? '' : 's'}-${minute}Z`,
    start: new Date(now.getTime() - days * DAY_MS),
    end: now,
    partial: false,
  }
}

/** How a report names its period: `daily report for 2026-11-30`. */
export function describeReportPeriod(period: ReportPeriod): string {
  if (period.kind === 'rolling') {
    return `report for ${period.start.toISOString()} to ${period.end.toISOString()}`
  }
  return `${period.kind} report for ${period.key}${period.partial ? ' (partial)' : ''}`
}
