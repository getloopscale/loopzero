// Which sessions follow what (`createSignalProvider`), kept in PostgreSQL, so a webhook answered by
// one replica reaches the sessions that subscribed on any other.
import type { SignalSubscriptionStore } from '../control/signal-subscriptions.js'

import {
  isValidTableName,
  migrationOnce,
  type PostgresMigrationTrack,
  quotedNames,
} from './migrations.js'
import type { PostgresPool } from './postgres-pool.js'
import { PostgresStoreError, type PostgresStoreOperation } from './postgres-store-error.js'

const DEFAULT_TABLE = 'loopzero_signal_subscriptions'

const SUBSCRIPTION_TRACK: PostgresMigrationTrack = {
  family: 'signal-subscriptions',
  migrations: [
    {
      version: 1,
      name: 'signal-subscriptions',
      statements: (t) => [
        `CREATE TABLE ${t} (session_id TEXT NOT NULL, resource TEXT NOT NULL, PRIMARY KEY (session_id, resource))`,
        `CREATE INDEX ON ${t} (resource)`,
      ],
    },
  ],
}

/** A subscription store over PostgreSQL. */
export interface PostgresSignalSubscriptionStore extends SignalSubscriptionStore {
  /** Apply the migrations now, so a host can refuse its start on a database it cannot use. */
  ready(): Promise<void>
}

/** Subscriptions in one PostgreSQL table (default `loopzero_signal_subscriptions`). */
export function createPostgresSignalSubscriptionStore(
  pool: PostgresPool,
  options: { readonly table?: string } = {},
): PostgresSignalSubscriptionStore {
  const table = options.table ?? DEFAULT_TABLE
  if (!isValidTableName(table)) throw PostgresStoreError.invalidTable(table)
  const ident = quotedNames(table).table
  const migrate = migrationOnce(pool, table, SUBSCRIPTION_TRACK)
  const ready = (): Promise<void> => PostgresStoreError.wrap('migrate', table, migrate)

  async function values(
    operation: PostgresStoreOperation,
    sql: string,
    params: unknown[],
  ): Promise<string[]> {
    await ready()
    const result = await PostgresStoreError.wrap(operation, table, () =>
      pool.query<{ value: string }>(sql, params),
    )
    return result.rows.map((row) => row.value)
  }

  return {
    ready,
    async add(sessionId, resource) {
      await values(
        'record',
        `INSERT INTO ${ident} (session_id, resource) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING resource AS value`,
        [sessionId, resource],
      )
    },
    async remove(sessionId, resource) {
      const removed = await values(
        'record',
        `DELETE FROM ${ident} WHERE session_id = $1 AND resource = $2 RETURNING resource AS value`,
        [sessionId, resource],
      )
      return removed.length > 0
    },
    sessionsOf: (resource) =>
      values(
        'read',
        `SELECT session_id AS value FROM ${ident} WHERE resource = $1 ORDER BY session_id COLLATE "C"`,
        [resource],
      ),
    resourcesOf: (sessionId) =>
      values(
        'read',
        `SELECT resource AS value FROM ${ident} WHERE session_id = $1 ORDER BY resource COLLATE "C"`,
        [sessionId],
      ),
  }
}
