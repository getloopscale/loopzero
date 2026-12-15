/**
 * Feedback on an agent's runs: what `export const feedback` declares, and the routes it turns on.
 *
 *  - `POST /api/agents/<name>/feedback` rates a run by its trace id.
 *  - `GET /api/agents/<name>/feedback?traceId=<id>` returns what the caller may read.
 *  - `PUT /api/agents/<name>/feedback/<id>` replaces what the caller wrote.
 */

import type { RouteSubject } from '../../core/contracts/route-policy.js'
import { getObservabilityAdapter } from '../observability-bootstrap.js'
import { type CsrfMode, validateCsrfRequest } from '../security/csrf.js'

import { type Feedback, getFeedbackStore } from './feedback-store.js'

/** What a scorer is told about a run besides its answer. */
export interface ScoredRun {
  readonly input: string
  readonly conversation: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
  readonly toolCalls: readonly {
    readonly name: string
    readonly input: Record<string, unknown>
    readonly output?: string
    readonly isError: boolean
  }[]
}

/** Scores a finished run from 0 to 1. Every `Scorers.*` of `loopzero-sdk/eval` is one. */
export interface RunScorer {
  readonly name: string
  readonly score: (
    output: string,
    expected: undefined,
    run: ScoredRun,
  ) => RunScore | Promise<RunScore>
}

interface RunScore {
  readonly score: number
  readonly reason?: string
}

/** `export const feedback` of an agent. `{}` turns the routes on. */
export interface AgentFeedback {
  /**
   * Who may read everybody's feedback, and the scores. The others read what they wrote themselves.
   * It is never asked about an anonymous caller. Default: nobody.
   */
  readonly canReadAll?: (subject: RouteSubject) => boolean | Promise<boolean>
  /**
   * Scorers of the runs people make, each on a share of them: 0 is none and 1 is all. They run in
   * this process once the answer is out, so a scorer that asks a model costs a call per scored run.
   */
  readonly scorers?: readonly { readonly scorer: RunScorer; readonly sampleRate: number }[]
}

/** The agent's `feedback` export, checked; `undefined` when it declares none. */
export function readAgentFeedback(mod: unknown): AgentFeedback | undefined {
  const declared = (mod as { feedback?: unknown } | null | undefined)?.feedback
  if (declared === undefined) return undefined
  if (declared === null || typeof declared !== 'object') {
    throw new Error('feedback must be an object, such as `export const feedback = {}`')
  }
  const feedback = declared as AgentFeedback
  for (const { scorer, sampleRate } of feedback.scorers ?? []) {
    if (!(sampleRate >= 0 && sampleRate <= 1)) {
      throw new Error(
        `feedback.scorers: sampleRate of "${scorer.name}" must be from 0 to 1, got ${sampleRate}`,
      )
    }
  }
  return feedback
}

const RATINGS_PATH = /^\/api\/agents\/([^/]+)\/feedback$/
const RATING_PATH = /^\/api\/agents\/([^/]+)\/feedback\/([^/]+)$/

/** The agent and, on a `PUT`, the feedback that `method` and `urlPath` name; `null` for no such route. */
export function matchFeedbackPath(
  method: string,
  urlPath: string,
): { name: string; feedbackId?: string } | null {
  if (method === 'GET' || method === 'POST') {
    const match = RATINGS_PATH.exec(urlPath)
    return match === null ? null : { name: decodeURIComponent(match[1]) }
  }
  const match = method === 'PUT' ? RATING_PATH.exec(urlPath) : null
  return match === null
    ? null
    : { name: decodeURIComponent(match[1]), feedbackId: decodeURIComponent(match[2]) }
}

/** Store `feedback`, and export it as a span of its trace so the tracing backend shows it too. */
export async function recordFeedback(feedback: Feedback): Promise<void> {
  await getFeedbackStore().create(feedback)
  exportFeedback(feedback)
}

function exportFeedback(feedback: Feedback): void {
  getObservabilityAdapter()
    ?.startSpan(
      'agent.feedback',
      {
        agent: feedback.agentName,
        'feedback.id': feedback.id,
        'feedback.source': feedback.source,
        'gen_ai.evaluation.name': feedback.name,
        'gen_ai.evaluation.score.value': feedback.value,
        'gen_ai.evaluation.explanation': feedback.comment,
      },
      {
        traceId: feedback.traceId,
        ...(feedback.spanId === undefined ? {} : { parentSpanId: feedback.spanId }),
      },
    )
    .end()
}

const MAX_BODY_CHARS = 16_384
const MAX_COMMENT_CHARS = 4_000
const MAX_NAME_CHARS = 100
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1_000
const TRACE_ID = /^[0-9a-f]{32}$/
const SPAN_ID = /^[0-9a-f]{16}$/

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

const refuse = (status: number, code: string, message: string): Response =>
  json(status, { error: { code, message } })

/** A request the caller got wrong, with the field in the message. */
class InvalidFeedback extends Error {}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (text.length > MAX_BODY_CHARS) throw new InvalidFeedback('the body is too large')
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new InvalidFeedback('the body must be a JSON object')
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidFeedback('the body must be a JSON object')
  }
  return body as Record<string, unknown>
}

function idOf(value: unknown, field: string, pattern: RegExp, length: number): string {
  if (typeof value === 'string' && pattern.test(value)) return value
  throw new InvalidFeedback(`${field} must be ${length} lowercase hex characters`)
}

function textOf(value: unknown, field: string, max: number): string {
  if (typeof value === 'string' && value !== '' && value.length <= max) return value
  throw new InvalidFeedback(`${field} must be a string of 1 to ${max} characters`)
}

function ratingOf(body: Record<string, unknown>): { value: number; comment?: string } {
  const { value, comment } = body
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) {
    throw new InvalidFeedback('value must be a number from 0 (worst) to 1 (best)')
  }
  if (comment === undefined) return { value }
  return { value, comment: textOf(comment, 'comment', MAX_COMMENT_CHARS) }
}

interface FeedbackRequest {
  readonly agentName: string
  readonly feedbackId?: string
  readonly feedback: AgentFeedback
  readonly subject: RouteSubject | null
  readonly csrfMode: CsrfMode
}

async function post(request: Request, { agentName, subject }: FeedbackRequest): Promise<Response> {
  const body = await readBody(request)
  const now = Date.now()
  const feedback: Feedback = {
    id: globalThis.crypto.randomUUID(),
    agentName,
    traceId: idOf(body.traceId, 'traceId', TRACE_ID, 32),
    ...(body.spanId === undefined ? {} : { spanId: idOf(body.spanId, 'spanId', SPAN_ID, 16) }),
    name: body.name === undefined ? 'rating' : textOf(body.name, 'name', MAX_NAME_CHARS),
    ...ratingOf(body),
    author: subject?.id ?? null,
    source: 'person',
    createdAt: now,
    updatedAt: now,
  }
  await recordFeedback(feedback)
  return json(201, feedback)
}

async function put(request: Request, context: FeedbackRequest): Promise<Response> {
  const { agentName, feedbackId = '', subject } = context
  const rating = ratingOf(await readBody(request))
  // The same answer for feedback of somebody else and for none at all, so an id says nothing.
  const changed =
    subject === null
      ? undefined
      : await getFeedbackStore().update(
          { id: feedbackId, agentName, author: subject.id },
          { ...rating, updatedAt: Date.now() },
        )
  if (changed === undefined) {
    return refuse(404, 'NOT_FOUND', 'You wrote no feedback with this id.')
  }
  exportFeedback(changed)
  return json(200, changed)
}

function limitOf(params: URLSearchParams): number {
  const limit = Number(params.get('limit') ?? DEFAULT_LIMIT)
  if (Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT) return limit
  throw new InvalidFeedback(`limit must be an integer from 1 to ${MAX_LIMIT}`)
}

async function get(request: Request, context: FeedbackRequest): Promise<Response> {
  const { agentName, feedback, subject } = context
  const params = new URL(request.url).searchParams
  const traceId = params.get('traceId')
  const all = subject !== null && (await feedback.canReadAll?.(subject)) === true
  // Anonymous callers share one author, so the trace is what keeps them apart: its id went only to
  // the caller that started the run.
  if (traceId === null && !all) throw new InvalidFeedback('traceId is required')
  const found = await getFeedbackStore().list({
    agentName,
    ...(traceId === null ? {} : { traceId: idOf(traceId, 'traceId', TRACE_ID, 32) }),
    ...(all ? {} : { author: subject?.id ?? null }),
    limit: limitOf(params),
  })
  return json(200, { feedback: found })
}

/** Answer a feedback route for a caller the agent's policy admitted. */
export async function handleFeedback(
  request: Request,
  context: FeedbackRequest,
): Promise<Response> {
  const reads = request.method === 'GET'
  if (!reads && context.csrfMode === 'strict') {
    const csrf = validateCsrfRequest(request)
    if (!csrf.valid) return refuse(403, 'CSRF_FAILED', `CSRF check failed: ${csrf.reason}`)
  }
  try {
    if (reads) return await get(request, context)
    return await (context.feedbackId === undefined ? post : put)(request, context)
  } catch (error) {
    if (error instanceof InvalidFeedback) return refuse(400, 'BAD_REQUEST', error.message)
    throw error
  }
}
