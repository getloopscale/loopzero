import { HostError } from '../host-error.js'

/** One finished turn's usage: where it ran, on which model, its token counts and its cost when priced. */
export interface UsageRecord {
  /** Where the turn came from, such as `channel`, `control` or `webchat`. */
  readonly surface: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  /** Absent when the model has no price: the turn is counted in `unpricedTurns`, never as $0. */
  readonly costUsd?: number
}

/** The sums of a group of turns. `costUsd` adds only priced turns. */
export interface UsageTotals {
  readonly turns: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
  readonly unpricedTurns: number
}

/** The sums of the turns of one surface or one model. */
export interface UsageGroup extends UsageTotals {
  readonly key: string
}

/** What `summary()` returns: the totals since `since`, and the same split by surface and by model. */
export interface UsageSummary {
  /** When counting began, in epoch milliseconds: the tally lives in memory and starts with the process. */
  readonly since: number
  readonly totals: UsageTotals
  readonly bySurface: readonly UsageGroup[]
  readonly byModel: readonly UsageGroup[]
}

export interface UsageTally {
  record(entry: UsageRecord): void
  summary(): UsageSummary
}

interface Sums {
  turns: number
  inputTokens: number
  outputTokens: number
  costUsd: number
  unpricedTurns: number
}

const empty = (): Sums => ({
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  unpricedTurns: 0,
})

function add(sums: Sums, entry: UsageRecord): void {
  sums.turns += 1
  sums.inputTokens += entry.inputTokens
  sums.outputTokens += entry.outputTokens
  if (entry.costUsd === undefined) sums.unpricedTurns += 1
  else sums.costUsd += entry.costUsd
}

function count(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0)
    throw new HostError(
      'INVALID_USAGE',
      `usage record: ${name} must be a non-negative integer, got ${String(value)}`,
    )
}

/** Groups by key, the costliest first and then by turns, so the page lists what matters first. */
function groups(by: Map<string, Sums>): UsageGroup[] {
  return [...by.entries()]
    .map(([key, sums]) => ({ key, ...sums }))
    .sort((a, b) => b.costUsd - a.costUsd || b.turns - a.turns || a.key.localeCompare(b.key))
}

/**
 * Token and cost totals of the turns a process ran, by surface and by model, kept in memory from
 * `now()` on: an operator's view of what the instance spent since it started. A record with a
 * negative or fractional count, or a negative cost, is refused with `INVALID_USAGE`.
 */
export function createUsageTally(options: { readonly now?: () => number } = {}): UsageTally {
  const since = (options.now ?? Date.now)()
  const totals = empty()
  const bySurface = new Map<string, Sums>()
  const byModel = new Map<string, Sums>()
  const into = (map: Map<string, Sums>, key: string): Sums => {
    const found = map.get(key)
    if (found !== undefined) return found
    const created = empty()
    map.set(key, created)
    return created
  }
  return {
    record(entry) {
      count(entry.inputTokens, 'inputTokens')
      count(entry.outputTokens, 'outputTokens')
      if (entry.costUsd !== undefined && !(Number.isFinite(entry.costUsd) && entry.costUsd >= 0))
        throw new HostError(
          'INVALID_USAGE',
          `usage record: costUsd must be a non-negative number, got ${String(entry.costUsd)}`,
        )
      add(totals, entry)
      add(into(bySurface, entry.surface), entry)
      add(into(byModel, entry.model), entry)
    },
    summary() {
      return {
        since,
        totals: { ...totals },
        bySurface: groups(bySurface),
        byModel: groups(byModel),
      }
    },
  }
}
