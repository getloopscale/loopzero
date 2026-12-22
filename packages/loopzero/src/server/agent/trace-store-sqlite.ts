/**
 * Traces on Node's `node:sqlite`, for one process that should keep them across a restart, such as
 * `loopzero dev` on a laptop. Loaded lazily, as the usage store does, so a runtime without
 * `node:sqlite` fails when it asks for this store and not when it imports the module.
 */
import { createRequire } from 'node:module'

import {
  DEFAULT_RETENTION,
  PRUNE_EVERY,
  type StoredRunRecord,
  type StoredSpan,
  summaryOfRun,
  type TraceQuery,
  type TraceRetention,
  type TraceStore,
  type TraceSummary,
} from './trace-store.js'

interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint }
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}

function openDatabase(path: string): SqliteDatabase {
  let DatabaseSync: new (path: string) => SqliteDatabase
  try {
    const require_ = createRequire(import.meta.url)
    ;({ DatabaseSync } = require_('node:sqlite') as {
      DatabaseSync: new (path: string) => SqliteDatabase
    })
  } catch {
    throw new Error(
      `createSqliteTraceStore needs \`node:sqlite\`, which this Node does not provide (running ${process.version}). ` +
        'Use Node 22.19 or newer, createInMemoryTraceStore, or createPostgresTraceStore.',
    )
  }
  try {
    return new DatabaseSync(path)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`createSqliteTraceStore could not open "${path}": ${reason}`, { cause: error })
  }
}

export interface SqliteTraceStoreOptions {
  /** The database file. Its directory must exist. */
  readonly path: string
  /** Default: seven days and 100,000 spans. */
  readonly retention?: TraceRetention
}

/** A row as SQLite (numbers) or PostgreSQL (BIGINT and COUNT as strings) returns it. */
interface SpanRow {
  trace_id: string
  span_id: string
  parent_span_id: string | null
  name: string
  started_at: number | string
  ended_at: number | string
  status: StoredSpan['status']
  status_message: string | null
  attributes: string
}

type SummaryRow = SpanRow & { span_count: number | string }

export function spanOf(row: SpanRow): StoredSpan {
  return {
    traceId: row.trace_id,
    spanId: row.span_id,
    ...(row.parent_span_id === null ? {} : { parentSpanId: row.parent_span_id }),
    name: row.name,
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    status: row.status,
    ...(row.status_message === null ? {} : { statusMessage: row.status_message }),
    attributes: JSON.parse(row.attributes) as StoredSpan['attributes'],
  }
}

/** A run in a listing, from its run span row and the count of spans under it. */
export function summaryOf(row: SummaryRow): TraceSummary[] {
  const summary = summaryOfRun(spanOf(row), Number(row.span_count))
  return summary === undefined ? [] : [summary]
}

/** The listing query, with `$n` placeholders; `spans` is the span table. */
export function listSql(spans: string, placeholder: (n: number) => string): string {
  const p = placeholder
  return `SELECT r.*, (SELECT COUNT(*) FROM ${spans} s WHERE s.trace_id = r.trace_id
       AND (s.span_id = r.span_id OR (s.parent_span_id = r.span_id AND s.name <> 'agent.run' AND s.agent = r.agent))) AS span_count
     FROM ${spans} r
     WHERE r.name = 'agent.run' AND r.agent = ${p(1)}
       AND (${p(2)} IS NULL OR r.session_id = ${p(2)})
       AND (${p(3)} IS NULL OR (CASE WHEN r.status = 'error' THEN 'error' ELSE 'ok' END) = ${p(3)})
       AND (${p(4)} IS NULL OR r.ended_at >= ${p(4)}) AND (${p(5)} IS NULL OR r.ended_at <= ${p(5)})
     ORDER BY r.ended_at DESC LIMIT ${p(6)}`
}

/** The values of a listing query, in placeholder order. */
export function listValues(query: TraceQuery): unknown[] {
  return [
    query.agentName,
    query.sessionId ?? null,
    query.status ?? null,
    query.from ?? null,
    query.to ?? null,
    query.limit,
  ]
}

/** The column values of `span`, in the order the insert names them. */
export function spanValues(span: StoredSpan): unknown[] {
  const agent = span.attributes.agent
  const session = span.attributes.sessionId
  return [
    span.traceId,
    span.spanId,
    span.parentSpanId ?? null,
    span.name,
    span.startedAt,
    span.endedAt,
    span.status,
    span.statusMessage ?? null,
    JSON.stringify(span.attributes),
    typeof agent === 'string' ? agent : null,
    typeof session === 'string' ? session : null,
  ]
}

const SPAN_COLUMNS =
  'trace_id, span_id, parent_span_id, name, started_at, ended_at, status, status_message, attributes, agent, session_id'

/** Traces in a SQLite file that survives a restart of the process. */
export function createSqliteTraceStore(options: SqliteTraceStoreOptions): TraceStore {
  const retention = { ...DEFAULT_RETENTION, ...options.retention }
  const db = openDatabase(options.path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS trace_spans (
    trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_span_id TEXT, name TEXT NOT NULL,
    started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL, status TEXT NOT NULL,
    status_message TEXT, attributes TEXT NOT NULL, agent TEXT, session_id TEXT,
    PRIMARY KEY (trace_id, span_id))`)
  db.exec('CREATE INDEX IF NOT EXISTS trace_spans_ended ON trace_spans (ended_at)')
  db.exec('CREATE INDEX IF NOT EXISTS trace_spans_runs ON trace_spans (name, agent, ended_at)')
  db.exec(
    'CREATE TABLE IF NOT EXISTS trace_run_records (trace_id TEXT NOT NULL, run_span_id TEXT NOT NULL, run TEXT NOT NULL, PRIMARY KEY (trace_id, run_span_id))',
  )

  const insertSpan = db.prepare(
    `INSERT OR REPLACE INTO trace_spans (${SPAN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertRun = db.prepare(
    'INSERT OR REPLACE INTO trace_run_records (trace_id, run_span_id, run) VALUES (?, ?, ?)',
  )
  let recorded = 0

  const prune = (now = Date.now()): number => {
    let removed = Number(
      db.prepare('DELETE FROM trace_spans WHERE ended_at < ?').run(now - retention.maxAgeMs)
        .changes,
    )
    removed += Number(
      db
        .prepare(
          `DELETE FROM trace_spans WHERE rowid IN (SELECT rowid FROM trace_spans ORDER BY ended_at DESC LIMIT -1 OFFSET ?)`,
        )
        .run(retention.maxSpans).changes,
    )
    db.exec(
      // A run's record goes with its run span, even while other runs keep the trace.
      'DELETE FROM trace_run_records WHERE NOT EXISTS (SELECT 1 FROM trace_spans s WHERE s.trace_id = trace_run_records.trace_id AND s.span_id = trace_run_records.run_span_id)',
    )
    return removed
  }

  // Every method is async: `node:sqlite` throws (a locked file, a full disk), and a store must
  // reject so a caller that catches the promise keeps serving the run.
  return {
    async recordSpan(span) {
      await Promise.resolve()
      insertSpan.run(...spanValues(span))
      recorded += 1
      if (recorded % PRUNE_EVERY === 0) prune()
    },
    async recordRun(traceId, run) {
      await Promise.resolve()
      insertRun.run(traceId, run.runSpanId, JSON.stringify(run))
    },
    async list(query) {
      await Promise.resolve()
      const rows = db
        .prepare(listSql('trace_spans', () => '?'))
        .all(
          ...listValues(query).flatMap((value, index) =>
            index === 0 || index === 5 ? [value] : [value, value],
          ),
        ) as SummaryRow[]
      return rows.flatMap(summaryOf)
    },
    async get(traceId) {
      await Promise.resolve()
      const spans = (
        db
          .prepare('SELECT * FROM trace_spans WHERE trace_id = ? ORDER BY started_at')
          .all(traceId) as SpanRow[]
      ).map(spanOf)
      if (spans.length === 0) return undefined
      const rows = db
        .prepare('SELECT run FROM trace_run_records WHERE trace_id = ?')
        .all(traceId) as { run: string }[]
      return { spans, runs: rows.map((row) => JSON.parse(row.run) as StoredRunRecord) }
    },
    async countSpans() {
      await Promise.resolve()
      const row = db.prepare('SELECT COUNT(*) AS n FROM trace_spans').get() as { n: number }
      return row.n
    },
    async prune(now) {
      await Promise.resolve()
      return prune(now)
    },
  }
}
