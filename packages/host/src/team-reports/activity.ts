import { redactSecrets } from 'loopzero-gateway'

import type { ReportPeriod } from './period.js'
import { TeamReportError } from './report-error.js'

/** What one activity item records. */
export type TeamActivityKind =
  | 'pull_request_merged'
  | 'pull_request_opened'
  | 'issue_opened'
  | 'issue_closed'
  | 'commit'
  | 'message'

/** One thing a person did in the period. */
export interface TeamActivityItem {
  readonly kind: TeamActivityKind
  /** Who did it: a GitHub login, a Discord user name. */
  readonly actor: string
  /** A pull request's or issue's title, a commit's first line, a message's text. Untrusted. */
  readonly title: string
  /** Where: `owner/repo`, `#channel`. */
  readonly place: string
  /** `#12`, a short commit sha; absent for a message. */
  readonly reference?: string
  readonly url?: string
  /** ISO 8601. */
  readonly at: string
}

/** Where activity comes from: GitHub, Discord, or anything an app supplies. */
export interface TeamActivitySource {
  /** Shown in the report and its warnings, such as `github` or `discord`. */
  readonly name: string
  /** The items of `[period.start, period.end)`. Throws when it cannot read them. */
  collect(period: ReportPeriod, signal?: AbortSignal): Promise<readonly TeamActivityItem[]>
}

/** How one source fared. */
export interface SourceOutcome {
  readonly name: string
  readonly items: number
  /** Why it failed, redacted; absent when it did not. */
  readonly error?: string
}

/** The period's activity, every source gathered. */
export interface CollectedActivity {
  readonly period: ReportPeriod
  /** Oldest first. */
  readonly items: readonly TeamActivityItem[]
  readonly sources: readonly SourceOutcome[]
}

/** The fetch a source calls; the global `fetch` by default, a recorded answer in tests. */
export type TeamReportFetch = (
  url: string,
  init: { readonly headers: Record<string, string>; readonly signal?: AbortSignal },
) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>

export const defaultTeamReportFetch: TeamReportFetch = (url, init) => fetch(url, init)

const describe = (error: unknown): string =>
  redactSecrets(error instanceof Error ? error.message : String(error))

/**
 * Every source's items for `period`, gathered side by side. A source that fails is named with its
 * reason in `sources` and the report goes on with the others; when every source fails, a
 * `TeamReportError` `all_sources_failed` carries each failure as its cause.
 */
export async function collectTeamActivity(
  sources: readonly TeamActivitySource[],
  period: ReportPeriod,
  signal?: AbortSignal,
): Promise<CollectedActivity> {
  if (sources.length === 0) {
    throw new TeamReportError('invalid_options', 'a team report needs at least one activity source')
  }
  const settled = await Promise.allSettled(sources.map((source) => source.collect(period, signal)))
  const outcomes: SourceOutcome[] = []
  const items: TeamActivityItem[] = []
  const failures: unknown[] = []
  settled.forEach((result, index) => {
    const name = sources[index].name
    if (result.status === 'fulfilled') {
      const inWindow = result.value.filter((item) => {
        const at = Date.parse(item.at)
        return at >= period.start.getTime() && at < period.end.getTime()
      })
      items.push(...inWindow)
      outcomes.push({ name, items: inWindow.length })
    } else {
      failures.push(result.reason)
      outcomes.push({ name, items: 0, error: describe(result.reason) })
    }
  })
  if (failures.length === sources.length) {
    const reasons = outcomes.map((outcome) => `${outcome.name}: ${outcome.error ?? ''}`).join('; ')
    throw new TeamReportError('all_sources_failed', `every activity source failed: ${reasons}`, {
      cause: new AggregateError(failures, 'every activity source failed'),
    })
  }
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return { period, items, sources: outcomes }
}
