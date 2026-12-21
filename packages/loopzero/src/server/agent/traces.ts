/**
 * The routes that read the stored traces of an agent and score one again:
 *
 *  - `GET /api/agents/<name>/traces` lists the runs, newest first;
 *  - `GET /api/agents/<name>/traces/<traceId>` opens one run as its spans;
 *  - `POST /api/agents/<name>/traces/<traceId>/score` runs the agent's scorers on it.
 *
 * They exist only for an agent that exports `feedback`, and answer only a caller that
 * `feedback.canReadAll` accepts: whoever may read every rating and score may read the runs behind
 * them. Anyone else gets 403, an anonymous caller included.
 */
import type { RouteSubject } from '../../core/contracts/route-policy.js'
import { createLogger } from '../observability/logger.js'
import { type CsrfMode, validateCsrfRequest } from '../security/csrf.js'

import type { AgentFeedback } from './feedback.js'
import { storeScore } from './score-served-run.js'
import { getTraceStore, type TraceQuery, type TraceStore } from './trace-store.js'

const log = createLogger({ context: { scope: 'loopzero:traces' } })

const TRACES_PATH = /^\/api\/agents\/([^/]+)\/traces$/
const TRACE_PATH = /^\/api\/agents\/([^/]+)\/traces\/([0-9a-f]{32})$/
const SCORE_PATH = /^\/api\/agents\/([^/]+)\/traces\/([0-9a-f]{32})\/score$/
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 500

export interface TracePath {
  readonly name: string
  readonly traceId?: string
  readonly score?: true
}

/** The agent and trace that `method` and `urlPath` name; `null` for no such route. */
export function matchTracePath(method: string, urlPath: string): TracePath | null {
  if (method === 'POST') {
    const score = SCORE_PATH.exec(urlPath)
    return score === null
      ? null
      : { name: decodeURIComponent(score[1]), traceId: score[2], score: true }
  }
  if (method !== 'GET') return null
  const list = TRACES_PATH.exec(urlPath)
  if (list !== null) return { name: decodeURIComponent(list[1]) }
  const one = TRACE_PATH.exec(urlPath)
  return one === null ? null : { name: decodeURIComponent(one[1]), traceId: one[2] }
}

export interface TracesRequest extends TracePath {
  readonly agentName: string
  readonly feedback: AgentFeedback
  readonly subject: RouteSubject | null
  readonly csrfMode: CsrfMode
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function refuse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } })
}

class InvalidQuery extends Error {}

function numberParam(params: URLSearchParams, name: string): number | undefined {
  const raw = params.get(name)
  if (raw === null) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value)) throw new InvalidQuery(`${name} must be a number, got "${raw}"`)
  return value
}

function queryOf(request: Request, agentName: string): TraceQuery {
  const params = new URL(request.url).searchParams
  const status = params.get('status')
  if (status !== null && status !== 'ok' && status !== 'error') {
    throw new InvalidQuery(`status must be "ok" or "error", got "${status}"`)
  }
  const limit = numberParam(params, 'limit') ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new InvalidQuery(`limit must be an integer from 1 to ${MAX_LIMIT}, got ${limit}`)
  }
  const sessionId = params.get('sessionId')
  const from = numberParam(params, 'from')
  const to = numberParam(params, 'to')
  return {
    agentName,
    limit,
    ...(sessionId === null ? {} : { sessionId }),
    ...(status === null ? {} : { status }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  }
}

async function score(context: TracesRequest, traceId: string): Promise<Response> {
  const store = getTraceStore()
  const runs = ((await store?.get(traceId))?.runs ?? []).filter(
    (run) => run.agentName === context.agentName,
  )
  if (runs.length === 0) {
    return refuse(
      404,
      'NOT_FOUND',
      `no stored run of agent "${context.agentName}" has trace ${traceId}`,
    )
  }
  const scorers = (context.feedback.scorers ?? []).map(({ scorer }) => scorer)
  if (scorers.length === 0) {
    return refuse(409, 'NO_SCORERS', `agent "${context.agentName}" declares no feedback.scorers`)
  }
  const jobs = runs.flatMap((run) =>
    scorers.map((scorer) => ({
      scorer: scorer.name,
      done: storeScore(
        scorer,
        { agentName: context.agentName, input: run.input, traceId, runSpanId: run.runSpanId },
        run,
      ),
    })),
  )
  const results = await Promise.allSettled(jobs.map((job) => job.done))
  const failed = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [{ scorer: jobs[index]?.scorer ?? 'unknown', reason: String(result.reason) }]
      : [],
  )
  for (const failure of failed)
    log.error('a scorer failed on a stored run', { traceId, ...failure })
  return json(failed.length === 0 ? 200 : 502, {
    traceId,
    scored: jobs.length - failed.length,
    failed,
  })
}

async function list(request: Request, agentName: string, store: TraceStore): Promise<Response> {
  try {
    return json(200, { traces: await store.list(queryOf(request, agentName)) })
  } catch (error) {
    if (error instanceof InvalidQuery) return refuse(400, 'BAD_REQUEST', error.message)
    throw error
  }
}

export async function handleTraces(request: Request, context: TracesRequest): Promise<Response> {
  if (context.score === true && context.csrfMode === 'strict') {
    const csrf = validateCsrfRequest(request)
    if (!csrf.valid) return refuse(403, 'CSRF_FAILED', `CSRF check failed: ${csrf.reason}`)
  }
  const { subject, feedback } = context
  if (subject === null || (await feedback.canReadAll?.(subject)) !== true) {
    return refuse(
      403,
      'FORBIDDEN',
      'reading the traces of an agent needs a caller that feedback.canReadAll accepts',
    )
  }
  const store = getTraceStore()
  if (store === undefined) {
    return refuse(
      404,
      'NO_TRACE_STORE',
      'this app keeps no traces: set one with setTraceStore at startup',
    )
  }
  const { traceId } = context
  if (traceId === undefined) return list(request, context.agentName, store)
  if (context.score === true) return score(context, traceId)
  // A trace can hold runs of several agents; this agent's readers see only its own.
  const trace = await store.get(traceId)
  const spans = (trace?.spans ?? []).filter((span) => span.attributes.agent === context.agentName)
  if (!spans.some((span) => span.name === 'agent.run')) {
    return refuse(404, 'NOT_FOUND', `no stored trace ${traceId} for agent "${context.agentName}"`)
  }
  const runs = (trace?.runs ?? []).filter((run) => run.agentName === context.agentName)
  return json(200, { traceId, spans, runs })
}
