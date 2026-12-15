/** The feedback store on PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { PoolLike } from '../storage/storage-types.js'

import type { Feedback, FeedbackStore } from './feedback-store.js'
import { checkedPrefix, once } from './postgres-migration.js'

export interface PostgresFeedbackStoreOptions {
  readonly pool: PoolLike
  /** Prefix of the table `<prefix>_feedback`. Default `loopzero`. */
  readonly tablePrefix?: string
}

/**
 * Feedback that every instance on the same database reads. Creates its table on first use, and
 * deletes nothing: how long to keep what people wrote is the app's decision.
 */
export function createPostgresFeedbackStore(options: PostgresFeedbackStoreOptions): FeedbackStore {
  const table = `${checkedPrefix('feedback store', options.tablePrefix ?? 'loopzero')}_feedback`
  const { pool } = options
  const ready = once(async () => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL, trace_id TEXT NOT NULL, author TEXT, source TEXT NOT NULL, created_at BIGINT NOT NULL, feedback JSONB NOT NULL)`,
    )
    await pool.query(
      `CREATE INDEX IF NOT EXISTS ${table}_trace ON ${table} (agent_name, trace_id, created_at)`,
    )
    await pool.query(
      `CREATE INDEX IF NOT EXISTS ${table}_latest ON ${table} (agent_name, created_at)`,
    )
  })
  return {
    async create(feedback) {
      await ready()
      await pool.query(
        `INSERT INTO ${table} (id, agent_name, trace_id, author, source, created_at, feedback) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          feedback.id,
          feedback.agentName,
          feedback.traceId,
          feedback.author,
          feedback.source,
          feedback.createdAt,
          JSON.stringify(feedback),
        ],
      )
    },
    async list({ agentName, traceId, author, limit }) {
      await ready()
      const { rows } = await pool.query<{ feedback: Feedback }>(
        `SELECT feedback FROM ${table} WHERE agent_name = $1 AND ($2::text IS NULL OR trace_id = $2) AND ($3::boolean OR (source = 'person' AND author IS NOT DISTINCT FROM $4::text)) ORDER BY created_at DESC, id LIMIT $5`,
        [agentName, traceId ?? null, author === undefined, author ?? null, limit],
      )
      return rows.map((row) => row.feedback)
    },
    async update({ id, agentName, author }, change) {
      await ready()
      const { rows } = await pool.query<{ feedback: Feedback }>(
        `UPDATE ${table} SET feedback = (feedback - 'comment') || $4::jsonb WHERE id = $1 AND agent_name = $2 AND author = $3 RETURNING feedback`,
        [id, agentName, author, JSON.stringify(change)],
      )
      return rows.at(0)?.feedback
    },
  }
}
