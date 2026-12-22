/**
 * The traces of served agent runs, kept by the server so a past run can be listed, opened as its
 * tree of spans and scored again without an external tracing backend.
 *
 * A span reaches the store when it ends, through the recording adapter in `trace-recording.ts`,
 * and goes on to the configured exporter unchanged. Beside the spans of a run the store keeps what
 * a scorer reads (`StoredRunRecord`), which is never exported.
 */

import { processSlot } from '../../core/process-singleton.js'

/** One finished span. Times are epoch milliseconds. */
export interface StoredSpan {
  readonly traceId: string
  readonly spanId: string
  /** The span this one hangs under; absent for the root of the trace. */
  readonly parentSpanId?: string
  readonly name: string
  readonly startedAt: number
  readonly endedAt: number
  readonly status: 'ok' | 'error' | 'unset'
  readonly statusMessage?: string
  readonly attributes: Readonly<Record<string, string | number | boolean>>
}

/**
 * What a scorer reads about a run: the question, the answer and the tool calls. A trace can hold
 * several runs (a caller's `traceparent` puts every run it sends under one trace), so a record
 * belongs to its run span, and a later run never replaces an earlier one's record.
 */
export interface StoredRunRecord {
  /** The `agent.run` span of the run. */
  readonly runSpanId: string
  readonly agentName: string
  readonly input: string
  readonly answer: string
  readonly toolCalls: readonly {
    readonly name: string
    readonly input: Record<string, unknown>
    readonly output?: string
    readonly isError: boolean
  }[]
}

/** One run in a listing, read from its `agent.run` span. */
export interface TraceSummary {
  readonly traceId: string
  readonly runSpanId: string
  readonly agentName: string
  readonly sessionId?: string
  readonly status: 'ok' | 'error'
  readonly startedAt: number
  readonly endedAt: number
  readonly durationMs: number
  /** The run span and the spans directly under it. */
  readonly spanCount: number
  readonly model?: string
  readonly costUsd?: number
  readonly totalTokens?: number
}

export interface TraceQuery {
  readonly agentName: string
  readonly sessionId?: string
  readonly status?: 'ok' | 'error'
  /** Runs that ended at or after this time. */
  readonly from?: number
  /** Runs that ended at or before this time. */
  readonly to?: number
  readonly limit: number
}

/** How much a store keeps. A span past either limit goes at the next prune. */
export interface TraceRetention {
  /** Spans that ended longer ago than this go. */
  readonly maxAgeMs?: number
  /** Past this many spans, the oldest go. */
  readonly maxSpans?: number
}

export interface StoredTrace {
  readonly spans: readonly StoredSpan[]
  /** The records of the runs in this trace that finished with an answer. */
  readonly runs: readonly StoredRunRecord[]
}

export interface TraceStore {
  recordSpan(span: StoredSpan): Promise<void>
  recordRun(traceId: string, run: StoredRunRecord): Promise<void>
  /** The runs of one agent, the latest first. */
  list(query: TraceQuery): Promise<TraceSummary[]>
  /** A trace with its spans, or `undefined` when none of its spans is kept. */
  get(traceId: string): Promise<StoredTrace | undefined>
  countSpans(): Promise<number>
  /** Drops what the retention no longer keeps, as of `now`; answers how many spans went. */
  prune(now?: number): Promise<number>
}

export const DEFAULT_RETENTION: Required<TraceRetention> = {
  maxAgeMs: 7 * 24 * 3_600_000,
  maxSpans: 100_000,
}

/** A store prunes itself once every this many spans it records. */
export const PRUNE_EVERY = 64

/** One summary for each `agent.run` span of a trace. */
function summarize(spans: readonly StoredSpan[]): TraceSummary[] {
  return spans.flatMap((span) => {
    if (span.name !== 'agent.run') return []
    // A run's spans hang directly under its `agent.run` span. Another run, of any agent, can name
    // that span as its parent through `traceparent`; it is a run of its own, not part of this one.
    const children = spans.filter(
      (child) =>
        child.parentSpanId === span.spanId &&
        child.name !== 'agent.run' &&
        child.attributes.agent === span.attributes.agent,
    ).length
    const summary = summaryOfRun(span, 1 + children)
    return summary === undefined ? [] : [summary]
  })
}

/** A run in a listing, from its run span; `undefined` for a run span that names no agent. */
export function summaryOfRun(run: StoredSpan, spanCount: number): TraceSummary | undefined {
  const agentName = run.attributes.agent
  if (typeof agentName !== 'string') return undefined
  const { attributes } = run
  const text = (key: string): string | undefined => {
    const value = attributes[key]
    return typeof value === 'string' ? value : undefined
  }
  const count = (key: string): number | undefined => {
    const value = attributes[key]
    return typeof value === 'number' ? value : undefined
  }
  const sessionId = text('sessionId')
  const model = text('gen_ai.request.model')
  const costUsd = count('cost.usd')
  const totalTokens = count('tokens.total')
  return {
    traceId: run.traceId,
    runSpanId: run.spanId,
    agentName,
    ...(sessionId === undefined ? {} : { sessionId }),
    status: run.status === 'error' ? 'error' : 'ok',
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: run.endedAt - run.startedAt,
    spanCount,
    ...(model === undefined ? {} : { model }),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  }
}

/** Whether `summary` is one of the runs `query` asks for. */
function matches(summary: TraceSummary, query: TraceQuery): boolean {
  return (
    summary.agentName === query.agentName &&
    (query.sessionId === undefined || summary.sessionId === query.sessionId) &&
    (query.status === undefined || summary.status === query.status) &&
    (query.from === undefined || summary.endedAt >= query.from) &&
    (query.to === undefined || summary.endedAt <= query.to)
  )
}

export interface InMemoryTraceStoreOptions {
  /** Default: one day and 10,000 spans, since it lives in the memory of the process. */
  readonly retention?: TraceRetention
}

/** Traces in the memory of this process, gone with it. */
export function createInMemoryTraceStore(options: InMemoryTraceStoreOptions = {}): TraceStore {
  const retention = { maxAgeMs: 24 * 3_600_000, maxSpans: 10_000, ...options.retention }
  const traces = new Map<string, { spans: StoredSpan[]; runs: Map<string, StoredRunRecord> }>()
  const traceOf = (traceId: string) => {
    const trace = traces.get(traceId) ?? { spans: [], runs: new Map<string, StoredRunRecord>() }
    traces.set(traceId, trace)
    return trace
  }
  let recorded = 0
  let size = 0

  const prune = (now = Date.now()): number => {
    let removed = 0
    const cutoff = now - retention.maxAgeMs
    const all = [...traces.values()].flatMap((t) => t.spans)
    const kept = new Set(
      all
        .filter((span) => span.endedAt >= cutoff)
        .sort((a, b) => b.endedAt - a.endedAt)
        .slice(0, retention.maxSpans),
    )
    for (const [traceId, trace] of traces) {
      const spans = trace.spans.filter((span) => kept.has(span))
      const removedIds = new Set(
        trace.spans.filter((span) => !kept.has(span)).map((span) => span.spanId),
      )
      removed += trace.spans.length - spans.length
      if (spans.length === 0 && trace.spans.length > 0) {
        traces.delete(traceId)
        continue
      }
      trace.spans = spans
      // A run's record goes with its run span, even while other runs keep the trace.
      for (const runSpanId of trace.runs.keys())
        if (removedIds.has(runSpanId)) trace.runs.delete(runSpanId)
    }
    size -= removed
    return removed
  }

  return {
    recordSpan(span) {
      traceOf(span.traceId).spans.push(span)
      size += 1
      recorded += 1
      if (recorded % PRUNE_EVERY === 0) prune()
      return Promise.resolve()
    },
    recordRun(traceId, run) {
      // The record may arrive before the run's last span; `get` answers only once a span is in.
      traceOf(traceId).runs.set(run.runSpanId, run)
      return Promise.resolve()
    },
    list(query) {
      const found = [...traces.values()]
        .flatMap((trace) => summarize(trace.spans))
        .filter((summary) => matches(summary, query))
        .sort((a, b) => b.endedAt - a.endedAt)
        .slice(0, query.limit)
      return Promise.resolve(found)
    },
    get(traceId) {
      const trace = traces.get(traceId)
      return Promise.resolve(
        trace === undefined || trace.spans.length === 0
          ? undefined
          : { spans: [...trace.spans], runs: [...trace.runs.values()] },
      )
    },
    countSpans: () => Promise.resolve(size),
    prune: (now) => Promise.resolve(prune(now)),
  }
}

// Per process, not per module instance: `loopzero start` reads them from another bundle chunk.
const configured = processSlot<TraceStore>('trace-store')
const developmentDefault = processSlot<TraceStore>('trace-store.development')

/**
 * Keep the traces of served runs in `store`; `undefined` keeps none (in development, the memory of
 * the process). Set it at startup.
 */
export function setTraceStore(store: TraceStore | undefined): void {
  configured.set(store)
  developmentDefault.set(undefined)
}

/** The store the server writes to, or `undefined` when it keeps no traces. */
export function getTraceStore(): TraceStore | undefined {
  const store = configured.get()
  if (store !== undefined) return store
  if (process.env.NODE_ENV !== 'development') return undefined
  const kept = developmentDefault.get()
  if (kept !== undefined) return kept
  const created = createInMemoryTraceStore()
  developmentDefault.set(created)
  return created
}
