// OC-131: the decision receipts of the approval gate (the audit log) in PostgreSQL: the same
// append and read as `createJsonlLedger`, so a host picks the backend from its settings.
import type { ApprovalLedger, ApprovalRecord } from '../auth/approval-ledger.js'

import {
  isValidTableName,
  migrationOnce,
  type PostgresMigrationTrack,
  quotedNames,
} from './migrations.js'
import type { PostgresPool } from './postgres-pool.js'
import { PostgresStoreError } from './postgres-store-error.js'

const DEFAULT_TABLE = 'loopzero_approval_receipts'

/**
 * The receipts' schema history. The indexed columns serve the questions an operator asks (one run,
 * one agent, a time range); `record` keeps the receipt as appended, so a read gives back exactly
 * what came in, as the JSON Lines file does.
 */
const APPROVAL_LEDGER_TRACK: PostgresMigrationTrack = {
  family: 'approval receipts',
  migrations: [
    {
      version: 1,
      name: 'approval_receipts',
      statements: (t) => [
        `CREATE TABLE ${t} (seq BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL, agent_id TEXT NOT NULL, tool TEXT NOT NULL, allowed BOOLEAN NOT NULL, decided_by TEXT NOT NULL, decided_at TIMESTAMPTZ NOT NULL, record TEXT NOT NULL)`,
        `CREATE INDEX ON ${t} (run_id)`,
        `CREATE INDEX ON ${t} (decided_at)`,
      ],
    },
  ],
}

/** An approval ledger over PostgreSQL, readable like the JSON Lines one. */
export interface PostgresApprovalLedger extends ApprovalLedger {
  read(): Promise<ApprovalRecord[]>
  /** Apply the migrations now, so a host can refuse its start on a database it cannot use. */
  ready(): Promise<void>
}

/**
 * The approval ledger in `table` of `pool` (default `loopzero_approval_receipts`). Its migrations
 * (ledger `<table>_migrations`) run on `ready()` or before the first append or read, whichever comes
 * first, so the ledger can be built where a host builds the file one. `append` is one INSERT, so a receipt is stored
 * whole or not at all; `read` returns every receipt in append order and throws on a row whose
 * receipt does not parse, as the file ledger throws on a damaged line. Failures are
 * {@link PostgresStoreError} naming the table and the operation.
 */
export function createPostgresApprovalLedger(
  pool: PostgresPool,
  options: { readonly table?: string } = {},
): PostgresApprovalLedger {
  const table = options.table ?? DEFAULT_TABLE
  if (!isValidTableName(table)) throw PostgresStoreError.invalidTable(table)
  const ident = quotedNames(table).table
  const migrate = migrationOnce(pool, table, APPROVAL_LEDGER_TRACK)
  const ready = (): Promise<void> => PostgresStoreError.wrap('migrate', table, migrate)
  return {
    ready,
    async append(record: ApprovalRecord): Promise<void> {
      await ready()
      await PostgresStoreError.wrap('append', table, () =>
        pool.query(
          `INSERT INTO ${ident} (run_id, agent_id, tool, allowed, decided_by, decided_at, record) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7)`,
          [
            record.runId,
            record.agentId,
            record.tool,
            record.allowed,
            record.decidedBy,
            record.at,
            JSON.stringify(record),
          ],
        ),
      )
    },
    async read(): Promise<ApprovalRecord[]> {
      await ready()
      const { rows } = await PostgresStoreError.wrap('read', table, () =>
        pool.query<{ seq: string; record: string }>(
          `SELECT seq, record FROM ${ident} ORDER BY seq`,
        ),
      )
      return rows.map((row) => {
        try {
          return JSON.parse(row.record) as ApprovalRecord
        } catch (cause) {
          throw new PostgresStoreError('read', table, `receipt ${row.seq} is damaged`, cause)
        }
      })
    },
  }
}
