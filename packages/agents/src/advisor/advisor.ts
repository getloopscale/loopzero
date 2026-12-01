/**
 * The advisor (OC-123): a code plugin that reviews a run while it works, on the session's own model,
 * and puts a short correction in front of the agent when it repeats a failing call or drifts from
 * what the person asked.
 *
 * ## How it rides the SDK's hooks
 *
 * - `pre_user_send` keeps the person's message. The SDK fires it before the run exists (its `runId`
 *   is empty), so the message waits under the agent id until `on_session_start` names the run.
 *   A run that starts with no message (a continuation, a resume) is never reviewed.
 * - `transform_tool_result` sees every batch of tool calls and results before the model reads them.
 *   It is the only tool-stage hook whose return value the SDK applies, so it is where a review runs
 *   and where a correction is delivered: appended to the batch's last result, read by the agent on
 *   its very next step, under the run's own permissions.
 * - `on_session_end` drops the run's state and aborts a review still waiting.
 *
 * ## Bounds
 *
 * A review runs on one of two triggers, at most `maxReviewsPerRun` times in a run: the same call
 * (same tool, same arguments) failing `repeatedFailures` times, or every `checkEveryToolCalls` tool
 * calls (`0` turns that trigger off). A review waits at most `timeoutMs`. Every review, including
 * one that failed or was skipped for the budget, reaches `onReview` with its token usage and cost,
 * and `totals()` adds them up.
 *
 * The reviewer gets the person's message, a short log of the run's tool calls and the reason for
 * the review, never the tools. Its answer must start with `NO_CHANGE` or `CORRECTION:`; anything
 * else delivers nothing. A correction equal to the one already given in the run is not given twice.
 *
 * **State is per instance.** Create one advisor per agent: a run is told apart by its id, but the
 * message waiting for its run is kept per agent id.
 */
import type { CostBreakdown, Plugin, TokenUsage } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import {
  INSTRUCTIONS_MAX_LENGTH,
  buildReviewPrompt,
  correctionNote,
  readVerdict,
  type AdvisorToolStep,
  type AdvisorTrigger,
} from './review-prompt.js'

type GeneralPlugin = Extract<Plugin, { kind: 'general' }>

/** What the reviewer model answered, with what the call cost when the provider reported it. */
export interface AdvisorModelAnswer {
  readonly text: string
  readonly usage?: TokenUsage
  readonly cost?: CostBreakdown
}

/**
 * One call to the reviewer model: the prompt in, its answer out. The caller makes it on the
 * session's own model with no tool; `signal` aborts it when the review times out or the run ends.
 */
export type AdvisorModel = (prompt: string, signal: AbortSignal) => Promise<AdvisorModelAnswer>

/**
 * How a review ended:
 * - `no_change`: the reviewer found the run on track.
 * - `correction`: a correction was given to the agent (see `delivered`).
 * - `repeated_correction`: the reviewer repeated the correction already given; nothing was added.
 * - `unrecognised`: the answer did not follow the reply contract; nothing was added.
 * - `failed`: the model call threw or timed out (see `error`); nothing was added.
 * - `budget_exhausted`: a trigger fired after the run used its reviews; no model call was made.
 *   Reported once per run.
 */
export type AdvisorOutcome =
  | 'no_change'
  | 'correction'
  | 'repeated_correction'
  | 'unrecognised'
  | 'failed'
  | 'budget_exhausted'

/** One review, as `onReview` receives it. */
export interface AdvisorReview {
  readonly agentId: string
  readonly runId: string
  readonly trigger: AdvisorTrigger
  readonly outcome: AdvisorOutcome
  /** The correction, for `correction` and `repeated_correction`. */
  readonly correction?: string
  /** `true` when the correction was appended to a tool result the agent reads next. */
  readonly delivered: boolean
  /** The reviews this run has made so far, this one included. */
  readonly reviewsInRun: number
  readonly durationMs: number
  readonly usage?: TokenUsage
  readonly cost?: CostBreakdown
  /** The failure, for `failed`. */
  readonly error?: string
}

/** Every review this advisor made, added up. */
export interface AdvisorTotals {
  /** Model calls made, failed ones included. */
  readonly reviews: number
  readonly corrections: number
  readonly failures: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  /** The sum of the costs the provider or the pricing table priced. */
  readonly costUsd: number
  /** Reviews whose cost was not known, so `costUsd` leaves them out. */
  readonly reviewsWithoutCost: number
}

export interface AdvisorOptions {
  readonly review: AdvisorModel
  /** Model calls a run may make. Default 2; 1 to 10. */
  readonly maxReviewsPerRun?: number
  /** Identical failing calls that trigger a review. Default 2; 2 to 20. */
  readonly repeatedFailures?: number
  /** Review every this many tool calls, judged against the request; `0` is off. Default 15; 0 to 1000. */
  readonly checkEveryToolCalls?: number
  /** Replaces the built-in definition of off course; at most 4000 characters. */
  readonly instructions?: string
  /** How long a review may take, in milliseconds. Default 60000; 1000 to 600000. */
  readonly timeoutMs?: number
  /** Called once per review. It runs inside the tool step, so it should return quickly. */
  readonly onReview?: (review: AdvisorReview) => void
}

export interface Advisor {
  /** Pass it in the agent's `plugins`. */
  readonly plugin: GeneralPlugin
  totals(): AdvisorTotals
}

/** An option `createAdvisor` refuses; the message names the option and the accepted range. */
export class AdvisorConfigError extends LoopZeroAgentError {
  override readonly name = 'AdvisorConfigError'
  readonly option: string

  constructor(option: string, detail: string) {
    super(`advisor: ${option} ${detail}`, { code: 'ADVISOR_CONFIG_INVALID', isRetryable: false })
    this.option = option
  }
}

const STEPS_KEPT = 30
const ARGS_SHOWN = 300
const OUTPUT_SHOWN = 500
/** Runs whose end was never seen are dropped past this many, oldest first. */
const RUNS_KEPT = 64

interface RunState {
  readonly agentId: string
  readonly request: string
  readonly steps: AdvisorToolStep[]
  readonly failures: Map<string, number>
  toolCalls: number
  nextCheckAt: number
  reviews: number
  budgetReported: boolean
  lastCorrection?: string
  readonly abort: AbortController
}

interface ToolCallSummaryLike {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}

interface ToolResultLike {
  type?: unknown
  toolUseId?: unknown
  content?: unknown
  isError?: unknown
}

function integer(
  option: string,
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const chosen = value ?? fallback
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) {
    throw new AdvisorConfigError(
      option,
      `must be an integer from ${String(min)} to ${String(max)}, got ${String(value)}`,
    )
  }
  return chosen
}

function instructionsOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') throw new AdvisorConfigError('instructions', 'must not be blank')
  if (trimmed.length > INSTRUCTIONS_MAX_LENGTH) {
    throw new AdvisorConfigError(
      'instructions',
      `must be at most ${String(INSTRUCTIONS_MAX_LENGTH)} characters, got ${String(trimmed.length)}`,
    )
  }
  return trimmed
}

function byKey([a]: [string, unknown], [b]: [string, unknown]): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** JSON with the keys of every object sorted, so the same arguments give the same signature. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(byKey)
    const members = entries.map(([key, item]) => JSON.stringify(key) + ':' + stableJson(item))
    return `{${members.join(',')}}`
  }
  // `JSON.stringify` answers `undefined` for `undefined`, a function or a symbol; arguments parsed
  // from the model's JSON hold none of them, and `null` keeps the signature a string if one slips in.
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return 'null'
  return JSON.stringify(value)
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function blockText(part: unknown): string {
  if (typeof part !== 'object' || part === null) return ''
  const block = part as { type?: unknown; text?: unknown }
  return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(blockText).join('') : ''
}

/** Append `note` to the batch's last result the agent will read; `false` when none can carry it. */
function appendNote(results: unknown, note: string): boolean {
  if (!Array.isArray(results)) return false
  for (let index = results.length - 1; index >= 0; index--) {
    const result = results[index] as ToolResultLike | null | undefined
    if (result?.type !== 'tool_result') continue
    if (typeof result.content === 'string') {
      result.content = `${result.content}\n\n${note}`
      return true
    }
    if (Array.isArray(result.content)) {
      result.content.push({ type: 'text', text: note })
      return true
    }
  }
  return false
}

type MutableTotals = { -readonly [K in keyof AdvisorTotals]: AdvisorTotals[K] }

function emptyTotals(): MutableTotals {
  return {
    reviews: 0,
    corrections: 0,
    failures: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    reviewsWithoutCost: 0,
  }
}

function countAnswer(totals: MutableTotals, answer: AdvisorModelAnswer | undefined): void {
  totals.reviews++
  const usage = answer?.usage
  if (usage !== undefined) {
    totals.inputTokens += usage.inputTokens
    totals.outputTokens += usage.outputTokens
    totals.cacheReadTokens += usage.cacheReadTokens ?? 0
    totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0
  }
  const amount = answer?.cost?.amountUsd
  if (amount === undefined) totals.reviewsWithoutCost++
  else totals.costUsd += amount
}

class ReviewTimeoutError extends Error {
  override readonly name = 'ReviewTimeoutError'
}

/** `review(prompt)` bounded by `timeoutMs` and by the run's own abort. */
async function boundedCall(
  review: AdvisorModel,
  prompt: string,
  timeoutMs: number,
  runAbort: AbortSignal,
): Promise<AdvisorModelAnswer> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const onRunAbort = (): void => {
    controller.abort(new Error('the run ended'))
  }
  runAbort.addEventListener('abort', onRunAbort, { once: true })
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new ReviewTimeoutError(`the review took longer than ${String(timeoutMs)} ms`)
      // Settle first, so the race reports the timeout and not the model's reaction to the abort.
      reject(error)
      controller.abort(error)
    }, timeoutMs)
  })
  try {
    return await Promise.race([review(prompt, controller.signal), expired])
  } finally {
    clearTimeout(timer)
    runAbort.removeEventListener('abort', onRunAbort)
  }
}

interface Fired {
  readonly trigger: AdvisorTrigger
  readonly repeated?: { readonly name: string; readonly times: number }
}

interface Settings {
  readonly review: AdvisorModel
  readonly maxReviews: number
  readonly repeatedFailures: number
  readonly checkEvery: number
  readonly timeoutMs: number
  readonly instructions: string | undefined
  readonly onReview: ((review: AdvisorReview) => void) | undefined
}

function resultsById(results: unknown): Map<string, ToolResultLike> {
  const byId = new Map<string, ToolResultLike>()
  if (!Array.isArray(results)) return byId
  for (const result of results as (ToolResultLike | null | undefined)[]) {
    if (typeof result?.toolUseId === 'string') byId.set(result.toolUseId, result)
  }
  return byId
}

/** Record the batch's calls in the run's state; the trigger it fires, if any. */
function recordBatch(
  settings: Settings,
  state: RunState,
  calls: readonly ToolCallSummaryLike[],
  results: unknown,
): Fired | undefined {
  const byId = resultsById(results)
  let repeated: { name: string; times: number } | undefined
  for (const call of calls) {
    const result = byId.get(call.id)
    const failed = result?.isError === true
    const args = stableJson(call.args)
    state.steps.push({
      name: call.name,
      args: cut(args, ARGS_SHOWN),
      failed,
      output: cut(textOf(result?.content), OUTPUT_SHOWN),
    })
    if (state.steps.length > STEPS_KEPT) state.steps.shift()
    state.toolCalls++
    if (!failed) continue
    const signature = `${call.name}\u0000${args}`
    const times = (state.failures.get(signature) ?? 0) + 1
    state.failures.set(signature, times)
    if (times >= settings.repeatedFailures && times > (repeated?.times ?? 0)) {
      repeated = { name: call.name, times }
    }
  }
  if (repeated !== undefined) return { trigger: 'repeated_failure', repeated }
  if (settings.checkEvery > 0 && state.toolCalls >= state.nextCheckAt) {
    while (state.nextCheckAt <= state.toolCalls) state.nextCheckAt += settings.checkEvery
    return { trigger: 'periodic_check' }
  }
  return undefined
}

function promptFor(settings: Settings, state: RunState, fired: Fired): string {
  return buildReviewPrompt({
    request: state.request,
    steps: state.steps,
    trigger: fired.trigger,
    ...(fired.repeated === undefined ? {} : { repeated: fired.repeated }),
    ...(state.lastCorrection === undefined ? {} : { previousCorrection: state.lastCorrection }),
    ...(settings.instructions === undefined ? {} : { instructions: settings.instructions }),
  })
}

/** Run one review for `fired` and deliver its correction into `results`. Never throws for the model. */
async function runReview(
  engine: { readonly settings: Settings; readonly totals: MutableTotals },
  state: RunState,
  runId: string,
  fired: Fired,
  results: unknown,
): Promise<void> {
  const { settings, totals } = engine
  const base = { agentId: state.agentId, runId, trigger: fired.trigger }
  const report = settings.onReview ?? ((): void => undefined)
  if (state.reviews >= settings.maxReviews) {
    if (state.budgetReported) return
    state.budgetReported = true
    report({
      ...base,
      outcome: 'budget_exhausted',
      delivered: false,
      reviewsInRun: state.reviews,
      durationMs: 0,
    })
    return
  }
  state.reviews++
  const started = Date.now()
  let answer: AdvisorModelAnswer
  try {
    answer = await boundedCall(
      settings.review,
      promptFor(settings, state, fired),
      settings.timeoutMs,
      state.abort.signal,
    )
  } catch (error) {
    // Reported, not swallowed: the review is an addition to the run, so its failure is told to
    // `onReview` and counted, and the person's run goes on without it.
    countAnswer(totals, undefined)
    totals.failures++
    const message = error instanceof Error ? error.message : String(error)
    report({
      ...base,
      outcome: 'failed',
      delivered: false,
      reviewsInRun: state.reviews,
      durationMs: Date.now() - started,
      error: message,
    })
    return
  }
  countAnswer(totals, answer)
  const spent = {
    ...base,
    reviewsInRun: state.reviews,
    durationMs: Date.now() - started,
    ...(answer.usage === undefined ? {} : { usage: answer.usage }),
    ...(answer.cost === undefined ? {} : { cost: answer.cost }),
  }
  const verdict = readVerdict(typeof answer.text === 'string' ? answer.text : '')
  if (verdict.kind !== 'correction') {
    report({ ...spent, outcome: verdict.kind, delivered: false })
    return
  }
  if (state.lastCorrection?.toLowerCase() === verdict.text.toLowerCase()) {
    report({ ...spent, outcome: 'repeated_correction', correction: verdict.text, delivered: false })
    return
  }
  const delivered = appendNote(results, correctionNote(verdict.text))
  if (delivered) {
    state.lastCorrection = verdict.text
    totals.corrections++
  }
  report({ ...spent, outcome: 'correction', correction: verdict.text, delivered })
}

function settingsOf(options: AdvisorOptions): Settings {
  if (typeof options.review !== 'function') {
    throw new AdvisorConfigError('review', 'must be a function')
  }
  return {
    review: options.review,
    maxReviews: integer('maxReviewsPerRun', options.maxReviewsPerRun, 2, 1, 10),
    repeatedFailures: integer('repeatedFailures', options.repeatedFailures, 2, 2, 20),
    checkEvery: integer('checkEveryToolCalls', options.checkEveryToolCalls, 15, 0, 1000),
    timeoutMs: integer('timeoutMs', options.timeoutMs, 60_000, 1000, 600_000),
    instructions: instructionsOf(options.instructions),
    onReview: options.onReview,
  }
}

function newRun(agentId: string, request: string, checkEvery: number): RunState {
  return {
    agentId,
    request,
    steps: [],
    failures: new Map(),
    toolCalls: 0,
    nextCheckAt: checkEvery,
    reviews: 0,
    budgetReported: false,
    abort: new AbortController(),
  }
}

/** Build an advisor. Its plugin goes in the agent's `plugins`; see the module comment. */
export function createAdvisor(options: AdvisorOptions): Advisor {
  const settings = settingsOf(options)
  const totals = emptyTotals()
  const waiting = new Map<string, string>()
  const runs = new Map<string, RunState>()

  const plugin: GeneralPlugin = {
    kind: 'general',
    name: 'loopzero-advisor',
    version: '1.0.0',
    register: (ctx) => {
      ctx.on('pre_user_send', (context) => {
        if (context.prompt.trim() !== '') waiting.set(context.agentId, context.prompt)
        return undefined
      })
      ctx.on('on_session_start', (context) => {
        const request = waiting.get(context.agentId)
        waiting.delete(context.agentId)
        if (request === undefined) return
        runs.set(context.runId, newRun(context.agentId, request, settings.checkEvery))
        for (const [runId, state] of runs) {
          if (runs.size <= RUNS_KEPT) break
          state.abort.abort()
          runs.delete(runId)
        }
      })
      ctx.on('on_session_end', (context) => {
        runs.get(context.runId)?.abort.abort()
        runs.delete(context.runId)
      })
      ctx.on('transform_tool_result', async (results, context) => {
        const state = runs.get(context.runId)
        if (state === undefined) return results
        const fired = recordBatch(settings, state, context.toolCalls, results)
        if (fired === undefined) return results
        await runReview({ settings, totals }, state, context.runId, fired, results)
        return results
      })
    },
  }

  return { plugin, totals: () => ({ ...totals }) }
}
