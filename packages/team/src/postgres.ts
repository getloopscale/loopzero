/** `loopzero-team/postgres`: gate records in PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { GateRecord, TeamStore } from './store.js'

export interface PostgresPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

export interface PostgresTeamStoreOptions {
  readonly pool: PostgresPoolLike
  /** Prefix of the table `<prefix>_team_gates`. One for each team. Default `loopzero`. */
  readonly tablePrefix?: string
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,36}$/

/** Gate records every instance on the same database shares. Creates its table on first use. */
export function createPostgresTeamStore(options: PostgresTeamStoreOptions): TeamStore {
  const { pool, tablePrefix: prefix = 'loopzero' } = options
  if (!IDENTIFIER.test(prefix)) {
    throw new TypeError(
      `tablePrefix must be a lowercase SQL identifier of at most 37 characters, got "${prefix}"`,
    )
  }
  const gates = `${prefix}_team_gates`

  let migrated: Promise<unknown> | undefined
  const query = async (text: string, values: unknown[]): Promise<GateRecord[]> => {
    // One query string without parameters is one transaction, so the lock holds until the table exists.
    migrated ??= pool.query(
      `SELECT pg_advisory_xact_lock(hashtext('${gates}'));
       CREATE TABLE IF NOT EXISTS ${gates} (
         position BIGINT GENERATED ALWAYS AS IDENTITY, id TEXT PRIMARY KEY, scope TEXT NOT NULL,
         decided BOOLEAN NOT NULL, record JSONB NOT NULL);
       CREATE INDEX IF NOT EXISTS ${gates}_scope ON ${gates} (scope, position);`,
    )
    try {
      await migrated
    } catch (error) {
      migrated = undefined
      throw error
    }
    return ((await pool.query(text, values)).rows as { record: GateRecord }[]).map(
      ({ record }) => record,
    )
  }

  return {
    async insert(record) {
      await query(
        `INSERT INTO ${gates} (id, scope, decided, record) VALUES ($1, $2, $3, $4::jsonb)`,
        [record.id, record.scope, record.decision !== undefined, JSON.stringify(record)],
      )
    },
    async insertIfAbsent(record) {
      const inserted = await query(
        `INSERT INTO ${gates} (id, scope, decided, record) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id) DO NOTHING RETURNING record`,
        [record.id, record.scope, record.decision !== undefined, JSON.stringify(record)],
      )
      const stored =
        inserted.at(0) ??
        (await query(`SELECT record FROM ${gates} WHERE id = $1`, [record.id])).at(0)
      if (stored === undefined) {
        // ON CONFLICT saw a row that is gone by the SELECT: only a delete between them does that.
        throw new Error(`Gate record "${record.id}" vanished between its insert and its read.`)
      }
      return stored
    },
    get: async (id) => (await query(`SELECT record FROM ${gates} WHERE id = $1`, [id])).at(0),
    async settle(id, decision) {
      const settled = await query(
        `UPDATE ${gates} SET decided = TRUE, record = record || jsonb_build_object('decision', $2::jsonb)
         WHERE id = $1 AND NOT decided RETURNING record`,
        [id, JSON.stringify(decision)],
      )
      return settled.length > 0
    },
    list: (scope) =>
      query(`SELECT record FROM ${gates} WHERE scope = $1 ORDER BY position`, [scope]),
  }
}
