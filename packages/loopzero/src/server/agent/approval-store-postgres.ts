/**
 * Pending approvals in Postgres (#38), for a deploy whose processes share a database rather than a
 * directory. One row per approval; `claim` and `claimExpired` delete and return in one statement,
 * so of two processes only one resumes a given approval.
 */
import type { PoolLike } from '../storage/storage-types.js'

import type { ApprovalStore, StoredApproval } from './approval-types.js'

export interface PostgresApprovalStoreOptions {
  readonly pool: PoolLike
  /** Table name (default `loopzero_approvals`). A plain identifier: letters, digits, `_`. */
  readonly tableName?: string
}

export interface PostgresApprovalStore extends ApprovalStore {
  claim(approvalId: string): Promise<StoredApproval | undefined>
  claimExpired(now: number, limit?: number): Promise<readonly StoredApproval[]>
  /** Creates the table and its index when they are missing. Safe to call on every boot. */
  migrate(): Promise<void>
}

const DEFAULT_TABLE = 'loopzero_approvals'
const IDENTIFIER = /^[A-Za-z_]\w{0,62}$/

interface Row {
  record: StoredApproval
}

export function createPostgresApprovalStore(
  opts: PostgresApprovalStoreOptions,
): PostgresApprovalStore {
  const table = opts.tableName ?? DEFAULT_TABLE
  if (!IDENTIFIER.test(table)) {
    throw new Error(
      `createPostgresApprovalStore: table name '${table}' is not a plain identifier (letters, digits, _)`,
    )
  }
  const { pool } = opts
  return {
    async migrate() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${table} (
        approval_id TEXT PRIMARY KEY,
        agent_name TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        record JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`)
      await pool.query(
        `CREATE INDEX IF NOT EXISTS ${table}_expires_at_idx ON ${table} (expires_at)`,
      )
    },
    async put(record) {
      await pool.query(
        `INSERT INTO ${table} (approval_id, agent_name, expires_at, record)
         VALUES ($1, $2, to_timestamp($3::float8 / 1000), $4::jsonb)
         ON CONFLICT (approval_id) DO UPDATE
           SET agent_name = EXCLUDED.agent_name, expires_at = EXCLUDED.expires_at,
               record = EXCLUDED.record`,
        [record.approvalId, record.agentName, String(record.expiresAt), JSON.stringify(record)],
      )
    },
    async get(approvalId) {
      const found = await pool.query<Row>(`SELECT record FROM ${table} WHERE approval_id = $1`, [
        approvalId,
      ])
      return found.rows[0]?.record
    },
    async delete(approvalId) {
      await pool.query(`DELETE FROM ${table} WHERE approval_id = $1`, [approvalId])
    },
    async list() {
      const found = await pool.query<Row>(`SELECT record FROM ${table} ORDER BY expires_at`)
      return found.rows.map((r) => r.record)
    },
    async claim(approvalId) {
      const taken = await pool.query<Row>(
        `DELETE FROM ${table} WHERE approval_id = $1 RETURNING record`,
        [approvalId],
      )
      return taken.rows[0]?.record
    },
    async claimExpired(now, limit = 100) {
      const taken = await pool.query<Row>(
        `DELETE FROM ${table} WHERE approval_id IN (
           SELECT approval_id FROM ${table}
           WHERE expires_at <= to_timestamp($1::float8 / 1000)
           ORDER BY expires_at
           LIMIT $2
           FOR UPDATE SKIP LOCKED)
         RETURNING record`,
        [String(now), limit],
      )
      return taken.rows.map((r) => r.record)
    },
  }
}
