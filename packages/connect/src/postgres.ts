/** `loopzero-connect/postgres`: connections in PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { ConnectionAttempt, ConnectionStore, StoredConnection } from './store.js'

export interface PostgresPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

export interface PostgresConnectionStoreOptions {
  readonly pool: PostgresPoolLike
  /** Prefix of the tables `<prefix>_connections` and `<prefix>_connection_attempts`. Default `loopzero`. */
  readonly tablePrefix?: string
}

interface ConnectionRow {
  user_id: string
  provider: string
  sealed: string
  connected_at: string
}

interface AttemptRow {
  state: string
  user_id: string
  provider: string
  sealed: string
  return_to: string
  expires_at: string
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,36}$/

const toConnection = (row: ConnectionRow): StoredConnection => ({
  userId: row.user_id,
  provider: row.provider,
  sealed: row.sealed,
  connectedAt: Number(row.connected_at),
})

const toAttempt = (row: AttemptRow): ConnectionAttempt => ({
  state: row.state,
  userId: row.user_id,
  provider: row.provider,
  sealed: row.sealed,
  returnTo: row.return_to,
  expiresAt: Number(row.expires_at),
})

/** Connections every instance on the same database shares. Creates its tables on first use. */
export function createPostgresConnectionStore(
  options: PostgresConnectionStoreOptions,
): ConnectionStore {
  const { pool, tablePrefix: prefix = 'loopzero' } = options
  if (!IDENTIFIER.test(prefix)) {
    throw new TypeError(
      `tablePrefix must be a lowercase SQL identifier of at most 37 characters, got "${prefix}"`,
    )
  }
  const connections = `${prefix}_connections`
  const attempts = `${prefix}_connection_attempts`

  let migrated: Promise<unknown> | undefined
  const rowsOf = async <Row>(text: string, values: unknown[]): Promise<Row[]> => {
    // One query string without parameters is one transaction, so the lock holds until the tables exist.
    migrated ??= pool.query(
      `SELECT pg_advisory_xact_lock(hashtext('${connections}'));
       CREATE TABLE IF NOT EXISTS ${connections} (
         user_id TEXT NOT NULL, provider TEXT NOT NULL, sealed TEXT NOT NULL, connected_at BIGINT NOT NULL,
         held_until BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (user_id, provider));
       CREATE TABLE IF NOT EXISTS ${attempts} (
         state TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, sealed TEXT NOT NULL,
         return_to TEXT NOT NULL, expires_at BIGINT NOT NULL);`,
    )
    try {
      await migrated
    } catch (error) {
      migrated = undefined
      throw error
    }
    return (await pool.query(text, values)).rows as Row[]
  }
  const one = async (text: string, values: unknown[]): Promise<StoredConnection | undefined> =>
    (await rowsOf<ConnectionRow>(text, values)).map(toConnection).at(0)

  return {
    async saveAttempt({ state, userId, provider, sealed, returnTo, expiresAt }) {
      await rowsOf(
        `WITH expired AS (DELETE FROM ${attempts} WHERE expires_at < $7)
         INSERT INTO ${attempts} (state, user_id, provider, sealed, return_to, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [state, userId, provider, sealed, returnTo, expiresAt, Date.now()],
      )
    },
    async takeAttempt(state) {
      const text = `DELETE FROM ${attempts} WHERE state = $1 RETURNING *`
      return (await rowsOf<AttemptRow>(text, [state])).map(toAttempt).at(0)
    },
    async saveConnection({ userId, provider, sealed, connectedAt }) {
      await rowsOf(
        `INSERT INTO ${connections} (user_id, provider, sealed, connected_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, provider)
         DO UPDATE SET sealed = $3, connected_at = $4, held_until = 0`,
        [userId, provider, sealed, connectedAt],
      )
    },
    getConnection: (userId, provider) =>
      one(`SELECT * FROM ${connections} WHERE user_id = $1 AND provider = $2`, [userId, provider]),
    async listConnections(userId) {
      const rows = await rowsOf<ConnectionRow>(
        `SELECT * FROM ${connections} WHERE user_id = $1 ORDER BY provider COLLATE "C"`,
        [userId],
      )
      return rows.map(toConnection)
    },
    async deleteConnection(userId, provider, sealed) {
      await rowsOf(
        `DELETE FROM ${connections}
         WHERE user_id = $1 AND provider = $2 AND ($3::text IS NULL OR sealed = $3)`,
        [userId, provider, sealed ?? null],
      )
    },
    holdConnection: (userId, provider, now, until) =>
      one(
        `UPDATE ${connections} SET held_until = $4
         WHERE user_id = $1 AND provider = $2 AND held_until <= $3 RETURNING *`,
        [userId, provider, now, until],
      ),
    async releaseConnection(userId, provider) {
      await rowsOf(
        `UPDATE ${connections} SET held_until = 0 WHERE user_id = $1 AND provider = $2`,
        [userId, provider],
      )
    },
    async replaceSealed(userId, provider, previous, next) {
      await rowsOf(
        `UPDATE ${connections} SET sealed = $4, held_until = 0
         WHERE user_id = $1 AND provider = $2 AND sealed = $3`,
        [userId, provider, previous, next],
      )
    },
  }
}
