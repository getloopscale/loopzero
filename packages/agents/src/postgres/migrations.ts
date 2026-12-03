// OC-131: versioned migrations for the PostgreSQL stores of this package. Each store keeps its
// own track in a ledger table beside its data (`<table>_migrations`), so a deployment that keeps
// only scheduled jobs never gets the usage tables, and a store added later never renumbers another.
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { PostgresClient, PostgresPool } from './postgres-pool.js'

/**
 * One forward step of a store's schema. Versions are dense from 1 and never reused: a shipped
 * migration is never edited, a change is a new version. The name is recorded beside the version so
 * an edited or foreign migration is caught as drift instead of being skipped.
 */
export interface PostgresMigration {
  readonly version: number
  readonly name: string
  /** DDL, given the store's already-quoted table name. Run in order, in one transaction. */
  statements(quotedTable: string): readonly string[]
}

/** The migrations of one kind of store. */
export interface PostgresMigrationTrack {
  /** The store kind, carried on the schema errors so an operator knows which ledger refused. */
  readonly family: string
  readonly migrations: readonly PostgresMigration[]
}

/** What {@link applyPostgresMigrations} did. */
export interface PostgresMigrationOutcome {
  readonly previousVersion: number
  readonly currentVersion: number
  readonly applied: readonly number[]
}

/** The table holds a schema version newer than this release knows. Upgrade the package. */
export class PostgresSchemaTooNewError extends LoopZeroAgentError {
  override readonly name = 'PostgresSchemaTooNewError'

  constructor(
    readonly table: string,
    readonly family: string,
    readonly found: number,
    readonly supported: number,
  ) {
    super(
      `PostgreSQL table "${table}" (${family}) is at schema version ${String(found)}, newer than the ${String(supported)} this release supports; upgrade loopzero-agents`,
      { code: 'POSTGRES_SCHEMA_TOO_NEW', isRetryable: false },
    )
  }
}

/** The ledger records a migration this release does not ship under that version and name. */
export class PostgresSchemaDriftError extends LoopZeroAgentError {
  override readonly name = 'PostgresSchemaDriftError'

  constructor(
    readonly table: string,
    readonly family: string,
    readonly version: number,
    readonly recordedName: string,
    readonly expectedName: string,
  ) {
    super(
      `PostgreSQL table "${table}" (${family}) records migration ${String(version)} as "${recordedName}", but this release ships "${expectedName}" there`,
      { code: 'POSTGRES_SCHEMA_DRIFT', isRetryable: false },
    )
  }
}

/** A store table name, unquoted: lowercase, so it never needs quoting rules beyond `"…"`. */
const TABLE_NAME = /^[a-z_][a-z0-9_]{0,51}$/

/** True when `table` is a name a PostgreSQL store accepts (52 characters at most, so its ledger fits). */
export function isValidTableName(table: string): boolean {
  return TABLE_NAME.test(table)
}

/** The quoted name of `table` and of its ledger. The caller validated `table`. */
export function quotedNames(table: string): { readonly table: string; readonly ledger: string } {
  return { table: `"${table}"`, ledger: `"${table}_migrations"` }
}

/**
 * Bring `table` up to the newest version of `track`, on a dedicated connection, in one transaction
 * under a transaction-scoped advisory lock. Two processes opening the same table at once apply each
 * migration exactly once, and the second sees the first's result. Refuses, before changing anything,
 * a table at a newer version ({@link PostgresSchemaTooNewError}) or one whose recorded migrations
 * differ from ours ({@link PostgresSchemaDriftError}). A failed step rolls the whole run back.
 */
export async function applyPostgresMigrations(
  pool: PostgresPool,
  table: string,
  track: PostgresMigrationTrack,
): Promise<PostgresMigrationOutcome> {
  const names = quotedNames(table)
  const supported = track.migrations.reduce((max, m) => Math.max(max, m.version), 0)
  const client = await pool.connect()
  let failure: unknown
  try {
    await client.query('BEGIN')
    try {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `loopzero:migrate:${table}`,
      ])
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${names.ledger} (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
      )
      const recorded = (
        await client.query<{ version: number; name: string }>(
          `SELECT version, name FROM ${names.ledger} ORDER BY version`,
        )
      ).rows
      const previous = recorded.reduce((max, r) => Math.max(max, r.version), 0)
      if (previous > supported) {
        throw new PostgresSchemaTooNewError(table, track.family, previous, supported)
      }
      const pending = pendingMigrations(table, track, recorded)
      for (const migration of pending) {
        for (const sql of migration.statements(names.table)) await client.query(sql)
        await client.query(`INSERT INTO ${names.ledger} (version, name) VALUES ($1, $2)`, [
          migration.version,
          migration.name,
        ])
      }
      await client.query('COMMIT')
      return {
        previousVersion: previous,
        currentVersion: supported,
        applied: pending.map((m) => m.version),
      }
    } catch (error) {
      await rollback(client, error)
      throw error
    }
  } catch (error) {
    failure = error
    throw error
  } finally {
    client.release(failure instanceof Error ? failure : failure !== undefined)
  }
}

function pendingMigrations(
  table: string,
  track: PostgresMigrationTrack,
  recorded: readonly { version: number; name: string }[],
): PostgresMigration[] {
  const done = new Set<number>()
  for (const row of recorded) {
    const ours = track.migrations.find((m) => m.version === row.version)
    if (ours?.name !== row.name) {
      throw new PostgresSchemaDriftError(
        table,
        track.family,
        row.version,
        row.name,
        ours?.name ?? '(none)',
      )
    }
    done.add(row.version)
  }
  return track.migrations.filter((m) => !done.has(m.version)).sort((a, b) => a.version - b.version)
}

/** Roll back after `failure`; a rollback that fails too is reported with the original. */
async function rollback(client: PostgresClient, failure: unknown): Promise<void> {
  try {
    await client.query('ROLLBACK')
  } catch (rollbackError) {
    throw new AggregateError(
      [failure, rollbackError],
      'PostgreSQL ROLLBACK failed after an earlier error',
    )
  }
}

/**
 * The migrations of `table` as a once-only step: the first call applies them, later calls share
 * that result, and a failed attempt is retried by the next call instead of being remembered.
 */
export function migrationOnce(
  pool: PostgresPool,
  table: string,
  track: PostgresMigrationTrack,
): () => Promise<void> {
  let applied: Promise<void> | undefined
  return () => {
    applied ??= applyPostgresMigrations(pool, table, track).then(
      () => undefined,
      (error: unknown) => {
        applied = undefined
        throw error
      },
    )
    return applied
  }
}
