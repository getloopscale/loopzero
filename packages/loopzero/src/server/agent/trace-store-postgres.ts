/** Traces in PostgreSQL, shared by every instance of an app that points at the same database. */
import type { PoolLike } from '../storage/storage-types.js'

import { checkedPrefix, once } from './postgres-migration.js'
import { spanOf, spanValues, summaryOf } from './trace-store-sqlite.js'
import {
  DEFAULT_RETENTION,
  PRUNE_EVERY,
  type StoredRunRecord,
  type TraceRetention,
  type TraceStore,
} from './trace-store.js'

export interface PostgresTraceStoreOptions {
  readonly pool: PoolLike
  /** Default `loopzero`: the tables are `<prefix>_trace_spans` and `<prefix>_trace_runs`. */
  readonly tablePrefix?: string
  /** Default: seven days and 100,000 spans. */
  readonly retention?: TraceRetention
}

export function createPostgresTraceStore(options: PostgresTraceStoreOptions): TraceStore {
  const prefix = checkedPrefix('trace store', options.tablePrefix ?? 'loopzero')
  const spans = `${prefix}_trace_spans`
  const runs = `${prefix}_trace_runs`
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
      `CREATE TABLE IF NOT EXISTS ${runs} (trace_id TEXT PRIMARY KEY, run TEXT NOT NULL)`,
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
      `DELETE FROM ${runs} r WHERE NOT EXISTS (SELECT 1 FROM ${spans} s WHERE s.trace_id = r.trace_id)`,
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
        `INSERT INTO ${runs} (trace_id, run) VALUES ($1, $2) ON CONFLICT (trace_id) DO UPDATE SET run = EXCLUDED.run`,
        [traceId, JSON.stringify(run)],
      )
    },
    async list(query) {
      await ready()
      const { rows } = await pool.query<Parameters<typeof summaryOf>[0]>(
        `SELECT r.trace_id, r.agent, r.session_id, r.status, r.started_at, r.ended_at, r.attributes,
           (SELECT COUNT(*) FROM ${spans} s WHERE s.trace_id = r.trace_id) AS span_count
         FROM ${spans} r
         WHERE r.name = 'agent.run' AND r.agent = $1
           AND ($2::text IS NULL OR r.session_id = $2)
           AND ($3::text IS NULL OR (CASE WHEN r.status = 'error' THEN 'error' ELSE 'ok' END) = $3)
           AND ($4::bigint IS NULL OR r.ended_at >= $4) AND ($5::bigint IS NULL OR r.ended_at <= $5)
         ORDER BY r.ended_at DESC LIMIT $6`,
        [
          query.agentName,
          query.sessionId ?? null,
          query.status ?? null,
          query.from ?? null,
          query.to ?? null,
          query.limit,
        ],
      )
      return rows.map(summaryOf)
    },
    async get(traceId) {
      await ready()
      const found = await pool.query<Parameters<typeof spanOf>[0]>(
        `SELECT * FROM ${spans} WHERE trace_id = $1 ORDER BY started_at`,
        [traceId],
      )
      if (found.rows.length === 0) return undefined
      const run = await pool.query<{ run: string }>(`SELECT run FROM ${runs} WHERE trace_id = $1`, [
        traceId,
      ])
      const row = run.rows.at(0)
      return {
        spans: found.rows.map(spanOf),
        ...(row === undefined ? {} : { run: JSON.parse(row.run) as StoredRunRecord }),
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
