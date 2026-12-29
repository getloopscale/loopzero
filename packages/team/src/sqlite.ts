/** `loopzero-team/sqlite`: gate records in one file, on Node's `node:sqlite`, for an app on one server. */
import { DatabaseSync } from 'node:sqlite'

import type { GateRecord, TeamStore } from './store.js'

export interface SqliteTeamStoreOptions {
  /** The database file, created on first use. Its directory must exist. */
  readonly path: string
}

/** Gate records that outlive the process. Several processes on one machine can share the file. */
export function createSqliteTeamStore({ path }: SqliteTeamStoreOptions): TeamStore {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS team_gates (
      position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, scope TEXT NOT NULL,
      decided INTEGER NOT NULL, record TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS team_gates_scope ON team_gates (scope, position);`)
  const insert = 'INSERT INTO team_gates (id, scope, decided, record) VALUES (?, ?, ?, ?)'
  const add = db.prepare(insert)
  const addIfAbsent = db.prepare(`${insert} ON CONFLICT (id) DO NOTHING`)
  const byId = db.prepare('SELECT record FROM team_gates WHERE id = ?')
  const byScope = db.prepare('SELECT record FROM team_gates WHERE scope = ? ORDER BY position')
  const decide = db.prepare(
    `UPDATE team_gates SET decided = 1, record = json_set(record, '$.decision', json(?))
     WHERE id = ? AND decided = 0`,
  )

  const recordOf = (row: unknown): GateRecord =>
    JSON.parse((row as { record: string }).record) as GateRecord
  const valuesOf = (record: GateRecord) =>
    [
      record.id,
      record.scope,
      record.decision === undefined ? 0 : 1,
      JSON.stringify(record),
    ] as const
  const read = (id: string): GateRecord | undefined => {
    const row = byId.get(id)
    return row && recordOf(row)
  }

  /* eslint-disable @typescript-eslint/require-await -- `async` turns a throw of SQLite into a rejection */
  return {
    async insert(record) {
      add.run(...valuesOf(record))
    },
    async insertIfAbsent(record) {
      addIfAbsent.run(...valuesOf(record))
      const stored = read(record.id)
      if (stored === undefined) {
        throw new Error(`Gate record "${record.id}" vanished between its insert and its read.`)
      }
      return stored
    },
    get: async (id) => read(id),
    settle: async (id, decision) => decide.run(JSON.stringify(decision), id).changes === 1,
    list: async (scope) => byScope.all(scope).map(recordOf),
  }
  /* eslint-enable @typescript-eslint/require-await */
}
