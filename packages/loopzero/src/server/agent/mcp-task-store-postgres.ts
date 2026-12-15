/** The MCP task store on PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { PoolLike } from '../storage/storage-types.js'

import type { McpTaskChange, McpTaskStore, StoredMcpTask } from './mcp-task-store.js'
import { checkedPrefix, once } from './postgres-migration.js'

export interface PostgresMcpTaskStoreOptions {
  readonly pool: PoolLike
  /** Prefix of the table `<prefix>_mcp_tasks`. Default `loopzero`. */
  readonly tablePrefix?: string
}

interface Row {
  readonly task: Omit<StoredMcpTask, 'inputResponses'>
  readonly responses: Record<string, unknown>
}

/**
 * Tasks every instance on the same database answers for. Creates its table on first use, and deletes
 * the expired tasks whenever one is created.
 */
export function createPostgresMcpTaskStore(options: PostgresMcpTaskStoreOptions): McpTaskStore {
  const table = `${checkedPrefix('MCP task store', options.tablePrefix ?? 'loopzero')}_mcp_tasks`
  const { pool } = options
  const ready = once(async () => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS ${table} (task_id TEXT PRIMARY KEY, expires_at BIGINT NOT NULL, open BOOLEAN NOT NULL, task JSONB NOT NULL, responses JSONB NOT NULL DEFAULT '{}')`,
    )
    await pool.query(`CREATE INDEX IF NOT EXISTS ${table}_expires_at ON ${table} (expires_at)`)
  })
  const read = ({ rows }: { rows: Row[] }): StoredMcpTask | undefined =>
    rows.length === 0 ? undefined : { ...rows[0].task, inputResponses: rows[0].responses }
  return {
    async create({ inputResponses, ...task }) {
      await ready()
      await pool.query(`DELETE FROM ${table} WHERE expires_at <= $1`, [Date.now()])
      await pool.query(
        `INSERT INTO ${table} (task_id, expires_at, open, task, responses) VALUES ($1, $2, TRUE, $3, $4)`,
        [task.taskId, task.expiresAt, JSON.stringify(task), JSON.stringify(inputResponses)],
      )
    },
    async get(taskId) {
      await ready()
      return read(
        await pool.query<Row>(
          `SELECT task, responses FROM ${table} WHERE task_id = $1 AND expires_at > $2`,
          [taskId, Date.now()],
        ),
      )
    },
    async update(taskId, change: McpTaskChange) {
      await ready()
      const ends =
        change.status !== undefined &&
        change.status !== 'working' &&
        change.status !== 'input_required'
      return read(
        await pool.query<Row>(
          `UPDATE ${table} SET task = task || $2::jsonb, open = NOT $3::boolean WHERE task_id = $1 AND open AND expires_at > $4 RETURNING task, responses`,
          [taskId, JSON.stringify(change), ends, Date.now()],
        ),
      )
    },
    async respond(taskId, responses) {
      await ready()
      await pool.query(
        `UPDATE ${table} SET responses = $2::jsonb || responses WHERE task_id = $1`,
        [taskId, JSON.stringify(responses)],
      )
    },
  }
}
