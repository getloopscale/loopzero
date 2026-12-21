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
  return new DatabaseSync(path)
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

interface SummaryRow {
  trace_id: string
  agent: string
  session_id: string | null
  status: string
  started_at: number | string
  ended_at: number | string
  attributes: string
  span_count: number | string
}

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

export function summaryOf(row: SummaryRow): TraceSummary {
  const attributes = JSON.parse(row.attributes) as StoredSpan['attributes']
  const model = attributes['gen_ai.request.model']
  const cost = attributes['cost.usd']
  const tokens = attributes['tokens.total']
  return {
    traceId: row.trace_id,
    agentName: row.agent,
    ...(row.session_id === null ? {} : { sessionId: row.session_id }),
    status: row.status === 'error' ? 'error' : 'ok',
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    durationMs: Number(row.ended_at) - Number(row.started_at),
    spanCount: Number(row.span_count),
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof cost === 'number' ? { costUsd: cost } : {}),
    ...(typeof tokens === 'number' ? { totalTokens: tokens } : {}),
  }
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
  db.exec('CREATE TABLE IF NOT EXISTS trace_runs (trace_id TEXT PRIMARY KEY, run TEXT NOT NULL)')

  const insertSpan = db.prepare(
    `INSERT OR REPLACE INTO trace_spans (${SPAN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertRun = db.prepare('INSERT OR REPLACE INTO trace_runs (trace_id, run) VALUES (?, ?)')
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
      'DELETE FROM trace_runs WHERE trace_id NOT IN (SELECT DISTINCT trace_id FROM trace_spans)',
    )
    return removed
  }

  return {
    recordSpan(span) {
      insertSpan.run(...spanValues(span))
      recorded += 1
      if (recorded % PRUNE_EVERY === 0) prune()
      return Promise.resolve()
    },
    recordRun(traceId, run) {
      insertRun.run(traceId, JSON.stringify(run))
      return Promise.resolve()
    },
    list(query) {
      const rows = db
        .prepare(
          `SELECT r.trace_id, r.agent, r.session_id, r.status, r.started_at, r.ended_at, r.attributes,
             (SELECT COUNT(*) FROM trace_spans s WHERE s.trace_id = r.trace_id) AS span_count
           FROM trace_spans r
           WHERE r.name = 'agent.run' AND r.agent = ?
             AND (? IS NULL OR r.session_id = ?)
             AND (? IS NULL OR (CASE WHEN r.status = 'error' THEN 'error' ELSE 'ok' END) = ?)
             AND (? IS NULL OR r.ended_at >= ?) AND (? IS NULL OR r.ended_at <= ?)
           ORDER BY r.ended_at DESC LIMIT ?`,
        )
        .all(
          query.agentName,
          query.sessionId ?? null,
          query.sessionId ?? null,
          query.status ?? null,
          query.status ?? null,
          query.from ?? null,
          query.from ?? null,
          query.to ?? null,
          query.to ?? null,
          query.limit,
        ) as SummaryRow[]
      return Promise.resolve(rows.map(summaryOf))
    },
    get(traceId) {
      const spans = (
        db
          .prepare('SELECT * FROM trace_spans WHERE trace_id = ? ORDER BY started_at')
          .all(traceId) as SpanRow[]
      ).map(spanOf)
      if (spans.length === 0) return Promise.resolve(undefined)
      const row = db.prepare('SELECT run FROM trace_runs WHERE trace_id = ?').get(traceId) as
        | { run: string }
        | undefined
      return Promise.resolve({
        spans,
        ...(row === undefined ? {} : { run: JSON.parse(row.run) as StoredRunRecord }),
      })
    },
    countSpans() {
      const row = db.prepare('SELECT COUNT(*) AS n FROM trace_spans').get() as { n: number }
      return Promise.resolve(row.n)
    },
    prune: (now) => Promise.resolve(prune(now)),
  }
}
