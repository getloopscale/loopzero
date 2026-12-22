/** Traces in PostgreSQL, shared by every instance of an app that points at the same database. */
import type { PoolLike } from '../storage/storage-types.js'

import { checkedPrefix, once } from './postgres-migration.js'
import { listSql, listValues, spanOf, spanValues, summaryOf } from './trace-store-sqlite.js'
import {
  DEFAULT_RETENTION,
  PRUNE_EVERY,
  type StoredRunRecord,
  type TraceRetention,
  type TraceStore,
} from './trace-store.js'

/** The PostgreSQL types of the listing query's six parameters, in order. */
const LIST_TYPES = ['text', 'text', 'text', 'bigint', 'bigint', 'int']

export interface PostgresTraceStoreOptions {
  readonly pool: PoolLike
  /** Default `loopzero`: the tables are `<prefix>_trace_spans` and `<prefix>_trace_run_records`. */
  readonly tablePrefix?: string
  /** Default: seven days and 100,000 spans. */
  readonly retention?: TraceRetention
}

export function createPostgresTraceStore(options: PostgresTraceStoreOptions): TraceStore {
  const prefix = checkedPrefix('trace store', options.tablePrefix ?? 'loopzero')
  const spans = `${prefix}_trace_spans`
  const runs = `${prefix}_trace_run_records`
  const retention = { ...DEFAULT_RETENTION, ...options.retention }
  const { pool } = options
  let recorded = 0

  const ready = once(async () => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${spans} (trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_span_id TEXT, name TEXT NOT NULL, started_at BIGINT NOT NULL, ended_at BIGINT NOT NULL, status TEXT NOT NULL, status_message TEXT, attributes TEXT NOT NULL, agent TEXT, session_id TEXT, PRIMARY KEY (trace_id, span_id))`,
    )
    await pool.query(`CREATE INDEX IF NOT EXISTS ${spans}_ended ON ${spans} (ended_at)`)
    await pool.query(`CREATE INDEX IF NOT EXISTS ${spans}_runs ON ${spans} (name, agent, ended_at)`)
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${runs} (trace_id TEXT NOT NULL, run_span_id TEXT NOT NULL, run TEXT NOT NULL, PRIMARY KEY (trace_id, run_span_id))`,
    )
  })

  const prune = async (now = Date.now()): Promise<number> => {
    await ready()
    const old = await pool.query(`DELETE FROM ${spans} WHERE ended_at < $1`, [
      now - retention.maxAgeMs,
    ])
    const over = await pool.query(
      `DELETE FROM ${spans} WHERE (trace_id, span_id) IN (SELECT trace_id, span_id FROM ${spans} ORDER BY ended_at DESC OFFSET $1)`,
      [retention.maxSpans],
    )
    await pool.query(
      // A run's record goes with its run span, even while other runs keep the trace.
      `DELETE FROM ${runs} r WHERE NOT EXISTS (SELECT 1 FROM ${spans} s WHERE s.trace_id = r.trace_id AND s.span_id = r.run_span_id)`,
    )
    return (old.rowCount ?? 0) + (over.rowCount ?? 0)
  }

  return {
    async recordSpan(span) {
      await ready()
      await pool.query(
        `INSERT INTO ${spans} (trace_id, span_id, parent_span_id, name, started_at, ended_at, status, status_message, attributes, agent, session_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (trace_id, span_id) DO UPDATE SET ended_at = EXCLUDED.ended_at, status = EXCLUDED.status,
           status_message = EXCLUDED.status_message, attributes = EXCLUDED.attributes`,
        spanValues(span),
      )
      recorded += 1
      if (recorded % PRUNE_EVERY === 0) await prune()
    },
    async recordRun(traceId, run) {
      await ready()
      await pool.query(
        `INSERT INTO ${runs} (trace_id, run_span_id, run) VALUES ($1, $2, $3) ON CONFLICT (trace_id, run_span_id) DO UPDATE SET run = EXCLUDED.run`,
        [traceId, run.runSpanId, JSON.stringify(run)],
      )
    },
    async list(query) {
      await ready()
      const { rows } = await pool.query<Parameters<typeof summaryOf>[0]>(
        listSql(spans, (n) => `$${String(n)}::${LIST_TYPES[n - 1] ?? 'text'}`),
        listValues(query),
      )
      return rows.flatMap(summaryOf)
    },
    async get(traceId) {
      await ready()
      const found = await pool.query<Parameters<typeof spanOf>[0]>(
        `SELECT * FROM ${spans} WHERE trace_id = $1 ORDER BY started_at`,
        [traceId],
      )
      if (found.rows.length === 0) return undefined
      const records = await pool.query<{ run: string }>(
        `SELECT run FROM ${runs} WHERE trace_id = $1`,
        [traceId],
      )
      return {
        spans: found.rows.map(spanOf),
        runs: records.rows.map((row) => JSON.parse(row.run) as StoredRunRecord),
      }
    },
    async countSpans() {
      await ready()
      const { rows } = await pool.query<{ n: string | number }>(
        `SELECT COUNT(*) AS n FROM ${spans}`,
      )
      return Number(rows[0]?.n ?? 0)
    },
    prune,
  }
}
