// OC-131: usage records in PostgreSQL: the `UsageStorageAdapter` that `InMemoryUsageStorage` and
// `loopzero/server/cost/sqlite` implement, durable and shared by every replica.
import type {
  ToolUsageRecord,
  UsageQuery,
  UsageRecord,
  UsageResult,
  UsageStorageAdapter,
} from '../usage/usage-types.js'

import {
  isValidTableName,
  migrationOnce,
  type PostgresMigrationTrack,
  quotedNames,
} from './migrations.js'
import type { PostgresPool } from './postgres-pool.js'
import { PostgresStoreError } from './postgres-store-error.js'

const DEFAULT_TABLE = 'loopzero_usage'

/**
 * Both record kinds in one table, discriminated by `kind`, as the SQLite adapter keeps them. The
 * cache columns and `priced` stay NULL when the record did not carry them: "not reported" is not 0.
 */
const USAGE_TRACK: PostgresMigrationTrack = {
  family: 'usage',
  migrations: [
    {
      version: 1,
      name: 'usage_records',
      statements: (t) => [
        `CREATE TABLE ${t} (seq BIGSERIAL PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('llm', 'tool')), user_id TEXT, recorded_at TIMESTAMPTZ NOT NULL, model TEXT, input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_write_tokens BIGINT, cost_usd DOUBLE PRECISION, priced BOOLEAN, conversation_id TEXT, tool_name TEXT, call_id TEXT, success BOOLEAN, duration_ms BIGINT, error_message TEXT)`,
        `CREATE INDEX ON ${t} (user_id, kind, recorded_at)`,
        `CREATE INDEX ON ${t} (recorded_at)`,
      ],
    },
  ],
}

/** The usage adapter over PostgreSQL. */
export interface PostgresUsageStorage extends UsageStorageAdapter {
  readonly name: 'postgres'
  /** The table the records are in. */
  readonly table: string
  /** Apply the migrations now, so a host can refuse its start on a database it cannot use. */
  ready(): Promise<void>
}

/**
 * Usage storage in `table` of `pool` (default `loopzero_usage`). Its migrations (ledger
 * `<table>_migrations`) run on `ready()` or before the first record or query, so it can be built at
 * module scope as `SqliteUsageStorage` is. Answers like the other adapters: a record without `kind` is an LLM
 * call; `getUsage` sums only LLM records, inclusive at both ends of the period; an omitted `userId`
 * or `period` matches every record; `model` narrows to one model; a record with `priced: false` is
 * counted in `runs` and `unpricedRuns` but not in `totalCostUsd`. Failures are
 * {@link PostgresStoreError} naming the table and the operation.
 */
export function createPostgresUsageStorage(
  pool: PostgresPool,
  options: { readonly table?: string } = {},
): PostgresUsageStorage {
  const table = options.table ?? DEFAULT_TABLE
  if (!isValidTableName(table)) throw PostgresStoreError.invalidTable(table)
  const ident = quotedNames(table).table
  const migrate = migrationOnce(pool, table, USAGE_TRACK)
  const ready = (): Promise<void> => PostgresStoreError.wrap('migrate', table, migrate)

  return {
    name: 'postgres',
    table,
    ready,
    async record(input: UsageRecord | ToolUsageRecord): Promise<void> {
      await ready()
      if ('kind' in input && input.kind === 'tool') {
        await PostgresStoreError.wrap('record', table, () =>
          pool.query(
            `INSERT INTO ${ident} (kind, user_id, recorded_at, conversation_id, tool_name, call_id, success, duration_ms, error_message) VALUES ('tool', $1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              input.userId ?? null,
              input.timestamp,
              input.conversationId,
              input.toolName,
              input.callId,
              input.success,
              Math.round(input.durationMs),
              input.errorMessage ?? null,
            ],
          ),
        )
        return
      }
      const llm: UsageRecord = input
      await PostgresStoreError.wrap('record', table, () =>
        pool.query(
          `INSERT INTO ${ident} (kind, user_id, recorded_at, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, priced) VALUES ('llm', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            llm.userId ?? null,
            llm.timestamp,
            llm.model,
            llm.tokens.input,
            llm.tokens.output,
            llm.tokens.cacheRead ?? null,
            llm.tokens.cacheWrite ?? null,
            llm.costUsd,
            llm.priced ?? null,
          ],
        ),
      )
    },
    async getUsage(query: UsageQuery = {}): Promise<UsageResult> {
      await ready()
      const { rows } = await PostgresStoreError.wrap('query', table, () =>
        pool.query<{ tokens: string; cost: number; runs: string; unpriced: string }>(
          `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::text AS tokens,
                  COALESCE(SUM(cost_usd) FILTER (WHERE priced IS DISTINCT FROM false), 0)::float8 AS cost,
                  COUNT(*)::text AS runs,
                  COUNT(*) FILTER (WHERE priced = false)::text AS unpriced
             FROM ${ident}
            WHERE kind = 'llm'
              AND ($1::text IS NULL OR user_id = $1)
              AND ($2::timestamptz IS NULL OR recorded_at >= $2)
              AND ($3::timestamptz IS NULL OR recorded_at <= $3)
              AND ($4::text IS NULL OR model = $4)`,
          [
            query.userId ?? null,
            query.period?.from ?? null,
            query.period?.to ?? null,
            query.model ?? null,
          ],
        ),
      )
      // An aggregate without GROUP BY answers exactly one row, zeros included.
      const [row] = rows
      return {
        totalTokens: Number(row.tokens),
        totalCostUsd: row.cost,
        runs: Number(row.runs),
        unpricedRuns: Number(row.unpriced),
      }
    },
  }
}
