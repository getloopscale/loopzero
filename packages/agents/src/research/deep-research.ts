/**
 * Deep research: answer one question from the web with a report whose every claim cites the source
 * it came from.
 *
 * The run has four stages, each bounded by the budget:
 *
 * 1. plan: one JSON-only model call splits the question into sub-questions;
 * 2. search: one search per sub-question (the original question fills any searches left over), and
 *    the results are merged into one candidate list, best rank first, each URL once;
 * 3. read: each candidate is fetched and the model copies, word for word, the passages that answer
 *    a sub-question. A passage is kept only when it really occurs in the page text, so a citation
 *    can never point at words the source does not contain;
 * 4. write: the model writes the report from the numbered passages only, each claim naming the
 *    passages it rests on. A claim that names no kept passage is dropped and counted.
 *
 * Search, page reading and the model call are ports the host passes in, so this module has no
 * network, key or model of its own, and a test supplies functions.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import type { WebSearchResult } from 'loopzero-sdk-tools'

import {
  CitationIndex,
  MAX_PASSAGES_PER_SOURCE,
  normalizeForMatch,
  passagesPrompt,
  PassagesSchema,
  planPrompt,
  PlanSchema,
  renderResearchMarkdown,
  reportPrompt,
  ReportSchema,
  type ReportDraft,
} from './research-report.js'
import type {
  DeepResearchOptions,
  DeepResearchReport,
  ResearchBudget,
  ResearchPage,
  ResearchPassage,
  ResearchProgress,
  ResearchStopReason,
  ResolvedResearchBudget,
} from './research-types.js'

export const DEFAULT_RESEARCH_BUDGET: ResolvedResearchBudget = {
  maxSubQuestions: 4,
  maxSearches: 6,
  maxSources: 8,
  maxDurationMs: 180_000,
  resultsPerSearch: 5,
  maxCharsPerSource: 12_000,
}

/** A question or budget the run refuses before it starts. Not retryable. */
export class DeepResearchConfigError extends LoopZeroAgentError {
  override readonly name = 'DeepResearchConfigError'

  constructor(detail: string) {
    super(`deep research: ${detail}`, { code: 'DEEP_RESEARCH_CONFIG', isRetryable: false })
  }
}

/** The caller's signal aborted the run. */
export class DeepResearchCancelledError extends LoopZeroAgentError {
  override readonly name = 'DeepResearchCancelledError'

  constructor(question: string, options: { cause?: unknown } = {}) {
    super(`deep research cancelled: ${JSON.stringify(question)}`, {
      code: 'DEEP_RESEARCH_CANCELLED',
      isRetryable: false,
      ...options,
    })
  }
}

/** The run used up `maxDurationMs` before its report was written. Retryable with a larger budget. */
export class DeepResearchTimeoutError extends LoopZeroAgentError {
  override readonly name = 'DeepResearchTimeoutError'
  readonly maxDurationMs: number

  constructor(question: string, maxDurationMs: number, stage: string) {
    super(
      `deep research ran out of its ${String(maxDurationMs)} ms budget while ${stage}: ${JSON.stringify(question)}`,
      { code: 'DEEP_RESEARCH_TIMEOUT', isRetryable: true },
    )
    this.maxDurationMs = maxDurationMs
  }
}

/** A stage that the run cannot go on without (the plan or the report) failed. */
export class DeepResearchStageError extends LoopZeroAgentError {
  override readonly name = 'DeepResearchStageError'
  readonly stage: 'plan' | 'write'

  constructor(stage: 'plan' | 'write', question: string, cause: unknown) {
    const action = stage === 'plan' ? 'plan' : 'write the report for'
    super(`deep research could not ${action} ${JSON.stringify(question)}: ${messageOf(cause)}`, {
      code: 'DEEP_RESEARCH_STAGE_FAILED',
      isRetryable: true,
      cause,
    })
    this.stage = stage
  }
}

/** Gathering stops at this share of `maxDurationMs`, so the report has the rest. */
const GATHER_SHARE = 0.7
/** Pages read at once. */
const READ_CONCURRENCY = 3
/** A quote shorter than this proves little, so it is not kept. */
const MIN_QUOTE_CHARS = 12
const MAX_QUESTION_CHARS = 2_000

type UnnumberedPassage = Omit<ResearchPassage, 'number'>

interface Candidate {
  readonly url: string
  readonly title: string
}

/** The budget with defaults filled, or {@link DeepResearchConfigError} naming the bad field. */
export function resolveResearchBudget(budget: ResearchBudget = {}): ResolvedResearchBudget {
  const given = Object.fromEntries(
    Object.entries(budget).filter(([, value]) => value !== undefined),
  )
  const resolved: ResolvedResearchBudget = { ...DEFAULT_RESEARCH_BUDGET, ...given }
  for (const [key, value] of Object.entries(resolved)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new DeepResearchConfigError(
        `budget.${key} must be a positive integer, got ${String(value)}`,
      )
    }
  }
  return resolved
}

/**
 * Run one deep research and resolve its report. Rejects with {@link DeepResearchConfigError} before
 * any port is called for an empty question or a bad budget, {@link DeepResearchCancelledError} when
 * `signal` aborts, {@link DeepResearchTimeoutError} when `maxDurationMs` runs out before the report is
 * written, and {@link DeepResearchStageError} when the plan or the report call fails. A failed search
 * or an unreadable page does not reject: it becomes a gap of the report.
 */
export async function runDeepResearch(options: DeepResearchOptions): Promise<DeepResearchReport> {
  const question = options.question.trim()
  if (question.length === 0) throw new DeepResearchConfigError('the question is empty')
  if (question.length > MAX_QUESTION_CHARS) {
    throw new DeepResearchConfigError(
      `the question is ${String(question.length)} characters; the limit is ${String(MAX_QUESTION_CHARS)}`,
    )
  }
  const budget = resolveResearchBudget(options.budget)
  const deadline = new AbortController()
  const timer = setTimeout(() => {
    deadline.abort(new Error('deep research time budget'))
  }, budget.maxDurationMs)
  const signal =
    options.signal === undefined
      ? deadline.signal
      : AbortSignal.any([options.signal, deadline.signal])
  const run = new ResearchRun({ question, budget, options, signal })
  try {
    return await run.execute()
  } catch (error) {
    if (options.signal?.aborted === true) {
      throw new DeepResearchCancelledError(question, { cause: error })
    }
    if (deadline.signal.aborted) {
      throw new DeepResearchTimeoutError(question, budget.maxDurationMs, run.stage)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

interface RunInput {
  readonly question: string
  readonly budget: ResolvedResearchBudget
  readonly options: DeepResearchOptions
  readonly signal: AbortSignal
}

class ResearchRun {
  stage = 'planning'
  private searches = 0
  private sourcesRead = 0
  private sourcesFailed = 0
  private passagesRejected = 0
  private readonly stoppedBy = new Set<ResearchStopReason>()
  private readonly gaps: string[] = []
  private readonly question: string
  private readonly budget: ResolvedResearchBudget
  private readonly options: DeepResearchOptions
  private readonly signal: AbortSignal
  private readonly now: () => number
  private readonly startedAt: number
  private readonly gatherUntil: number

  constructor(input: RunInput) {
    this.question = input.question
    this.budget = input.budget
    this.options = input.options
    this.signal = input.signal
    this.now = input.options.now ?? Date.now
    this.startedAt = this.now()
    this.gatherUntil = this.startedAt + Math.floor(this.budget.maxDurationMs * GATHER_SHARE)
  }

  async execute(): Promise<DeepResearchReport> {
    this.signal.throwIfAborted()
    const subQuestions = await this.plan()
    this.stage = 'searching'
    const candidates = await this.searchAll(subQuestions)
    this.stage = 'reading sources'
    const passages = await this.readAll(candidates, subQuestions)
    this.stage = 'writing the report'
    return this.write(subQuestions, passages)
  }

  private progress(event: ResearchProgress): void {
    this.options.onProgress?.(event)
  }

  /** `generate` raced against the run's signal; a failure that is not the signal's is passed to `onFailure`. */
  private async call<T, F>(
    work: () => Promise<T>,
    onFailure: (error: unknown) => F,
  ): Promise<T | F> {
    try {
      return await untilAborted(work(), this.signal)
    } catch (error) {
      this.signal.throwIfAborted()
      return onFailure(error)
    }
  }

  private async plan(): Promise<string[]> {
    const fail = (error: unknown): never => {
      throw new DeepResearchStageError('plan', this.question, error)
    }
    const raw = await this.call(
      () =>
        this.options.generate(
          planPrompt(this.question, this.budget.maxSubQuestions),
          PlanSchema,
          this.signal,
        ),
      fail,
    )
    const parsed = PlanSchema.safeParse(raw)
    if (!parsed.success) return fail(new Error(parsed.error.message))
    const unique = dedupe(parsed.data.subQuestions.map((text) => text.trim())).filter(
      (text) => text.length > 0,
    )
    const subQuestions = unique.slice(0, this.budget.maxSubQuestions)
    const planned = subQuestions.length === 0 ? [this.question] : subQuestions
    this.progress({ type: 'planned', subQuestions: planned })
    return planned
  }

  /** One search per sub-question, then the question itself while searches remain; results interleaved by rank. */
  private async searchAll(subQuestions: readonly string[]): Promise<Candidate[]> {
    const queries = dedupe([...subQuestions, this.question])
    if (queries.length > this.budget.maxSearches) {
      this.stoppedBy.add('searches')
      this.gaps.push(
        `Searched ${String(this.budget.maxSearches)} of ${String(queries.length)} queries; the search budget ran out.`,
      )
    }
    const lists: WebSearchResult[][] = []
    for (const query of queries.slice(0, this.budget.maxSearches)) {
      if (this.outOfGatherTime()) break
      this.searches += 1
      const results = await this.call(
        () => this.options.search(query, this.budget.resultsPerSearch),
        (error) => {
          this.gaps.push(`The search for ${JSON.stringify(query)} failed: ${messageOf(error)}.`)
          this.progress({ type: 'search_failed', query, reason: messageOf(error) })
          return undefined
        },
      )
      if (results === undefined) continue
      lists.push(results.slice(0, this.budget.resultsPerSearch))
      this.progress({ type: 'searched', query, results: results.length })
    }
    return interleave(lists)
  }

  private async readAll(
    candidates: readonly Candidate[],
    subQuestions: readonly string[],
  ): Promise<ResearchPassage[]> {
    if (candidates.length > this.budget.maxSources) {
      this.stoppedBy.add('sources')
      this.gaps.push(
        `Read ${String(this.budget.maxSources)} of ${String(candidates.length)} pages found; the source budget ran out.`,
      )
    }
    const queue = candidates.slice(0, this.budget.maxSources)
    const found: { index: number; passages: UnnumberedPassage[] }[] = []
    let next = 0
    const worker = async (): Promise<void> => {
      for (let index = next; index < queue.length; index = next) {
        if (this.outOfGatherTime()) return
        next = index + 1
        found.push({ index, passages: await this.readOne(queue[index], subQuestions) })
      }
    }
    const workers = Math.min(READ_CONCURRENCY, queue.length)
    await Promise.all(Array.from({ length: workers }, worker))
    // Numbered in search-rank order, whatever order the reads finished in.
    found.sort((a, b) => a.index - b.index)
    return found
      .flatMap((entry) => entry.passages)
      .map((passage, i) => ({ ...passage, number: i + 1 }))
  }

  private async readOne(
    candidate: Candidate,
    subQuestions: readonly string[],
  ): Promise<UnnumberedPassage[]> {
    const page: ResearchPage | undefined = await this.call(
      () => this.options.readSource(candidate.url, this.signal),
      (error) => {
        this.readFailed(candidate.url, messageOf(error))
        return undefined
      },
    )
    if (page === undefined) return []
    const text = page.text.slice(0, this.budget.maxCharsPerSource)
    if (text.trim().length === 0) {
      this.readFailed(candidate.url, 'the page has no readable text')
      return []
    }
    const prompt = passagesPrompt(this.question, subQuestions, candidate.url, text)
    const raw = await this.call(
      () => this.options.generate(prompt, PassagesSchema, this.signal),
      (error) => {
        this.readFailed(candidate.url, `examining it failed: ${messageOf(error)}`)
        return FAILED
      },
    )
    if (raw === FAILED) return []
    this.sourcesRead += 1
    const parsed = PassagesSchema.safeParse(raw)
    const quoted = parsed.success ? parsed.data.passages.slice(0, MAX_PASSAGES_PER_SOURCE) : []
    const haystack = normalizeForMatch(text)
    const pageTitle = page.title?.trim() ?? ''
    const title =
      [pageTitle, candidate.title, candidate.url].find((t) => t.length > 0) ?? candidate.url
    const kept: UnnumberedPassage[] = []
    for (const { quote } of quoted) {
      const needle = normalizeForMatch(quote)
      if (needle.length >= MIN_QUOTE_CHARS && haystack.includes(needle)) {
        kept.push({ url: candidate.url, title, quote: quote.trim() })
      } else {
        this.passagesRejected += 1
      }
    }
    this.progress({ type: 'read', url: candidate.url, passages: kept.length })
    return kept
  }

  private readFailed(url: string, reason: string): void {
    this.sourcesFailed += 1
    this.gaps.push(`Could not read ${url}: ${reason}.`)
    this.progress({ type: 'read_failed', url, reason })
  }

  private outOfGatherTime(): boolean {
    if (this.now() < this.gatherUntil) return false
    if (!this.stoppedBy.has('time')) {
      this.stoppedBy.add('time')
      this.gaps.push(
        'Gathering stopped early to leave time for the report; the time budget ran short.',
      )
    }
    return true
  }

  private async write(
    subQuestions: readonly string[],
    passages: readonly ResearchPassage[],
  ): Promise<DeepResearchReport> {
    if (passages.length === 0) {
      const gaps = ['No source yielded a verifiable passage, so the question is unanswered.']
      return this.assemble(subQuestions, { summary: [], sections: [], gaps }, passages)
    }
    this.progress({ type: 'writing', passages: passages.length })
    const fail = (error: unknown): never => {
      throw new DeepResearchStageError('write', this.question, error)
    }
    const prompt = reportPrompt(this.question, subQuestions, passages)
    const raw = await this.call(
      () => this.options.generate(prompt, ReportSchema, this.signal),
      fail,
    )
    const parsed = ReportSchema.safeParse(raw)
    if (!parsed.success) return fail(new Error(parsed.error.message))
    return this.assemble(subQuestions, parsed.data, passages)
  }

  private assemble(
    subQuestions: readonly string[],
    draft: ReportDraft,
    passages: readonly ResearchPassage[],
  ): DeepResearchReport {
    const index = new CitationIndex(passages)
    const summary = index.claims(draft.summary)
    const sections = draft.sections
      .map((section) => ({ heading: section.heading.trim(), claims: index.claims(section.claims) }))
      .filter((section) => section.claims.length > 0)
    const gaps = [
      ...draft.gaps.map((gap) => gap.trim()).filter((gap) => gap.length > 0),
      ...this.gaps,
    ]
    if (index.dropped > 0) {
      gaps.push(
        `${String(index.dropped)} sentence(s) of the draft cited no verified passage and were left out.`,
      )
    }
    const report = {
      question: this.question,
      subQuestions,
      summary,
      sections,
      gaps,
      sources: index.sources(),
      usage: {
        searches: this.searches,
        sourcesRead: this.sourcesRead,
        sourcesFailed: this.sourcesFailed,
        passagesRejected: this.passagesRejected,
        claimsDropped: index.dropped,
        elapsedMs: this.now() - this.startedAt,
        stoppedBy: [...this.stoppedBy],
      },
    }
    return { ...report, markdown: renderResearchMarkdown(report) }
  }
}

/** Marks a model call that failed, distinct from any value the model can return. */
const FAILED: unique symbol = Symbol('failed')

/** Each list's first result, then each list's second, ...; a URL already taken is skipped. */
function interleave(lists: readonly WebSearchResult[][]): Candidate[] {
  const seen = new Set<string>()
  const out: Candidate[] = []
  const longest = Math.max(0, ...lists.map((list) => list.length))
  for (let rank = 0; rank < longest; rank++) {
    for (const list of lists.filter((l) => rank < l.length)) {
      const result = list[rank]
      const url = canonicalUrl(result.url)
      if (url === undefined || seen.has(url)) continue
      seen.add(url)
      out.push({ url, title: result.title })
    }
  }
  return out
}

/** The URL without its fragment, or `undefined` when it is not an http(s) URL. */
function canonicalUrl(raw: string): string | undefined {
  if (!URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  url.hash = ''
  return url.toString()
}

/** Settles as `work`, or rejects with the abort reason as soon as `signal` aborts. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // A late settlement of an abandoned call must not surface as an unhandled rejection.
  work.catch(() => undefined)
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener('abort', onAbort)
      })
      .catch(() => undefined)
  })
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error ? reason : new Error('aborted')
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
