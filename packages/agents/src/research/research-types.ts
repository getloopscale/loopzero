/**
 * The types of a deep research run: the ports the host passes in, the budget, the progress events
 * and the report. Runtime code lives in `deep-research.ts` and `research-report.ts`.
 */
import type { WebSearchCallback } from 'loopzero-sdk-tools'
import type { z } from 'zod'

/**
 * Produces one object that satisfies `schema` for `prompt`, with no tools. `signal` aborts when the
 * run is cancelled or out of time; a port that ignores it is still abandoned at that moment.
 */
export type ResearchGenerate = (
  prompt: string,
  schema: z.ZodType,
  signal?: AbortSignal,
) => Promise<unknown>

/** The readable text of one fetched page. */
export interface ResearchPage {
  readonly text: string
  readonly title?: string
}

/** Fetches `url` and returns its readable text. Rejects when the page cannot be read. */
export type ResearchReadSource = (url: string, signal: AbortSignal) => Promise<ResearchPage>

/** Limits on one run. Every field is a positive integer; absent fields take the default. */
export interface ResearchBudget {
  /** Sub-questions the plan may hold. Default 4. */
  readonly maxSubQuestions?: number
  /** Calls to the search port. Default 6. */
  readonly maxSearches?: number
  /** Pages read (fetched and examined). Default 8. */
  readonly maxSources?: number
  /** Wall-clock time for the whole run, report included. Default 180 000 ms. */
  readonly maxDurationMs?: number
  /** Results asked of each search. Default 5. */
  readonly resultsPerSearch?: number
  /** Characters of each page the model examines. Default 12 000. */
  readonly maxCharsPerSource?: number
}

export type ResolvedResearchBudget = Required<ResearchBudget>

/** What the run reports as it goes, for a log line or a progress display. */
export type ResearchProgress =
  | { readonly type: 'planned'; readonly subQuestions: readonly string[] }
  | { readonly type: 'searched'; readonly query: string; readonly results: number }
  | { readonly type: 'search_failed'; readonly query: string; readonly reason: string }
  | { readonly type: 'read'; readonly url: string; readonly passages: number }
  | { readonly type: 'read_failed'; readonly url: string; readonly reason: string }
  | { readonly type: 'writing'; readonly passages: number }

export interface DeepResearchOptions {
  readonly question: string
  readonly search: WebSearchCallback
  readonly readSource: ResearchReadSource
  readonly generate: ResearchGenerate
  readonly budget?: ResearchBudget
  /** Cancels the run; it then rejects with `DeepResearchCancelledError`. */
  readonly signal?: AbortSignal
  readonly onProgress?: (event: ResearchProgress) => void
  /** The clock. Default `Date.now`. */
  readonly now?: () => number
}

/** One source the report cites, numbered in the order the report first cites it. */
export interface ResearchSource {
  readonly id: number
  readonly url: string
  readonly title: string
}

/** One sentence of the report and the passages, copied from its sources, that support it. */
export interface ResearchClaim {
  readonly text: string
  /** The ids of the sources the claim cites; never empty. */
  readonly sourceIds: readonly number[]
  /** The verbatim passages the claim rests on, each with the source it was copied from. */
  readonly evidence: readonly { readonly sourceId: number; readonly quote: string }[]
}

export interface ResearchSection {
  readonly heading: string
  readonly claims: readonly ResearchClaim[]
}

/** Why gathering stopped before every sub-question was searched and every candidate read. */
export type ResearchStopReason = 'searches' | 'sources' | 'time'

export interface ResearchUsage {
  readonly searches: number
  readonly sourcesRead: number
  readonly sourcesFailed: number
  /** Passages the model quoted that the page text did not contain; they are never cited. */
  readonly passagesRejected: number
  /** Claims the model wrote without a kept passage; they are left out of the report. */
  readonly claimsDropped: number
  readonly elapsedMs: number
  readonly stoppedBy: readonly ResearchStopReason[]
}

export interface DeepResearchReport {
  readonly question: string
  readonly subQuestions: readonly string[]
  readonly summary: readonly ResearchClaim[]
  readonly sections: readonly ResearchSection[]
  /** What the run could not answer or could not read, in plain sentences. */
  readonly gaps: readonly string[]
  readonly sources: readonly ResearchSource[]
  /** The report as Markdown: claims with `[n]` citations, the gaps and the numbered source list. */
  readonly markdown: string
  readonly usage: ResearchUsage
}

/** One passage kept from a page, numbered (from 1) as the report writer sees it. */
export interface ResearchPassage {
  readonly number: number
  readonly url: string
  readonly title: string
  readonly quote: string
}
