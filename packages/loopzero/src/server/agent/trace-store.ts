/**
 * The traces of served agent runs, kept by the server so a past run can be listed, opened as its
 * tree of spans and scored again without an external tracing backend.
 *
 * A span reaches the store when it ends, through the recording adapter in `trace-recording.ts`,
 * and goes on to the configured exporter unchanged. Beside the spans of a run the store keeps what
 * a scorer reads (`StoredRunRecord`), which is never exported.
 */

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

/** What a scorer reads about a run: the question, the answer and the tool calls. */
export interface StoredRunRecord {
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
  readonly agentName: string
  readonly sessionId?: string
  readonly status: 'ok' | 'error'
  readonly startedAt: number
  readonly endedAt: number
  readonly durationMs: number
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
  readonly run?: StoredRunRecord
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

/** The summary of a trace from its spans, or `undefined` when it has no `agent.run` span. */
export function summarize(traceId: string, spans: readonly StoredSpan[]): TraceSummary | undefined {
  const run = spans.find((span) => span.name === 'agent.run')
  const agentName = run?.attributes.agent
  if (run === undefined || typeof agentName !== 'string') return undefined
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
    traceId,
    agentName,
    ...(sessionId === undefined ? {} : { sessionId }),
    status: run.status === 'error' ? 'error' : 'ok',
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    durationMs: run.endedAt - run.startedAt,
    spanCount: spans.length,
    ...(model === undefined ? {} : { model }),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  }
}

/** Whether `summary` is one of the runs `query` asks for. */
export function matches(summary: TraceSummary, query: TraceQuery): boolean {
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
  const traces = new Map<string, { spans: StoredSpan[]; run?: StoredRunRecord }>()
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
      removed += trace.spans.length - spans.length
      if (spans.length === 0) traces.delete(traceId)
      else trace.spans = spans
    }
    size -= removed
    return removed
  }

  return {
    recordSpan(span) {
      const trace = traces.get(span.traceId) ?? { spans: [] }
      trace.spans.push(span)
      traces.set(span.traceId, trace)
      size += 1
      recorded += 1
      if (recorded % PRUNE_EVERY === 0) prune()
      return Promise.resolve()
    },
    recordRun(traceId, run) {
      // The run may arrive before the last span of its trace; `get` answers only once a span is in.
      traces.set(traceId, { ...(traces.get(traceId) ?? { spans: [] }), run })
      return Promise.resolve()
    },
    list(query) {
      const found = [...traces.entries()]
        .map(([traceId, trace]) => summarize(traceId, trace.spans))
        .filter(
          (summary): summary is TraceSummary => summary !== undefined && matches(summary, query),
        )
        .sort((a, b) => b.endedAt - a.endedAt)
        .slice(0, query.limit)
      return Promise.resolve(found)
    },
    get(traceId) {
      const trace = traces.get(traceId)
      return Promise.resolve(
        trace === undefined || trace.spans.length === 0
          ? undefined
          : { spans: [...trace.spans], ...(trace.run === undefined ? {} : { run: trace.run }) },
      )
    },
    countSpans: () => Promise.resolve(size),
    prune: (now) => Promise.resolve(prune(now)),
  }
}

let configured: TraceStore | undefined
let developmentDefault: TraceStore | undefined

/**
 * Keep the traces of served runs in `store`; `undefined` keeps none (in development, the memory of
 * the process). Set it at startup.
 */
export function setTraceStore(store: TraceStore | undefined): void {
  configured = store
  developmentDefault = undefined
}

/** The store the server writes to, or `undefined` when it keeps no traces. */
export function getTraceStore(): TraceStore | undefined {
  if (configured !== undefined) return configured
  if (process.env.NODE_ENV !== 'development') return undefined
  developmentDefault ??= createInMemoryTraceStore()
  return developmentDefault
}
