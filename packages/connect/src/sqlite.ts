/** `loopzero-connect/sqlite`: connections in one file, on Node's `node:sqlite`, for an app on one server. */
import { DatabaseSync } from 'node:sqlite'

import type { ConnectionAttempt, ConnectionStore, StoredConnection } from './store.js'

export interface SqliteConnectionStoreOptions {
  /** The database file, created on first use. Its directory must exist. */
  readonly path: string
}

const CONNECTION = 'user_id AS userId, provider, sealed, connected_at AS connectedAt'
const ATTEMPT =
  'state, user_id AS userId, provider, sealed, return_to AS returnTo, expires_at AS expiresAt'

/** Connections that outlive the process. Several processes on one machine can share the file. */
export function createSqliteConnectionStore({
  path,
}: SqliteConnectionStoreOptions): ConnectionStore {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS connections (
      user_id TEXT NOT NULL, provider TEXT NOT NULL, sealed TEXT NOT NULL, connected_at INTEGER NOT NULL,
      held_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, provider)) STRICT;
    CREATE TABLE IF NOT EXISTS connection_attempts (
      state TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL, sealed TEXT NOT NULL,
      return_to TEXT NOT NULL, expires_at INTEGER NOT NULL) STRICT;`)
  const mine = 'user_id = ? AND provider = ?'
  const dropExpired = db.prepare('DELETE FROM connection_attempts WHERE expires_at < ?')
  const addAttempt = db.prepare(
    `INSERT INTO connection_attempts (state, user_id, provider, sealed, return_to, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  const takeAttempt = db.prepare(
    `DELETE FROM connection_attempts WHERE state = ? RETURNING ${ATTEMPT}`,
  )
  const save = db.prepare(
    `INSERT INTO connections (user_id, provider, sealed, connected_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, provider)
     DO UPDATE SET sealed = excluded.sealed, connected_at = excluded.connected_at, held_until = 0`,
  )
  const get = db.prepare(`SELECT ${CONNECTION} FROM connections WHERE ${mine}`)
  const list = db.prepare(
    `SELECT ${CONNECTION} FROM connections WHERE user_id = ? ORDER BY provider`,
  )
  const drop = db.prepare(`DELETE FROM connections WHERE ${mine} AND sealed = ifnull(?, sealed)`)
  const hold = db.prepare(
    `UPDATE connections SET held_until = ? WHERE ${mine} AND held_until <= ? RETURNING ${CONNECTION}`,
  )
  const release = db.prepare(`UPDATE connections SET held_until = 0 WHERE ${mine}`)
  const replace = db.prepare(
    `UPDATE connections SET sealed = ?, held_until = 0 WHERE ${mine} AND sealed = ?`,
  )

  // A row has no prototype; callers get a plain object, as from the other stores.
  const connectionOf = (row: unknown): StoredConnection => ({ ...(row as StoredConnection) })
  const one = (row: unknown): StoredConnection | undefined =>
    row === undefined ? undefined : connectionOf(row)

  /* eslint-disable @typescript-eslint/require-await -- `async` turns a throw of SQLite into a rejection */
  return {
    async saveAttempt({ state, userId, provider, sealed, returnTo, expiresAt }) {
      dropExpired.run(Date.now())
      addAttempt.run(state, userId, provider, sealed, returnTo, expiresAt)
    },
    async takeAttempt(state) {
      const row = takeAttempt.get(state)
      return row && ({ ...row } as unknown as ConnectionAttempt)
    },
    async saveConnection({ userId, provider, sealed, connectedAt }) {
      save.run(userId, provider, sealed, connectedAt)
    },
    getConnection: async (userId, provider) => one(get.get(userId, provider)),
    listConnections: async (userId) => list.all(userId).map(connectionOf),
    async deleteConnection(userId, provider, sealed) {
      drop.run(userId, provider, sealed ?? null)
    },
    holdConnection: async (userId, provider, now, until) =>
      one(hold.get(until, userId, provider, now)),
    async releaseConnection(userId, provider) {
      release.run(userId, provider)
    },
    async replaceSealed(userId, provider, previous, next) {
      replace.run(next, userId, provider, previous)
    },
  }
  /* eslint-enable @typescript-eslint/require-await */
}
