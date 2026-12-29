/** `loopzero-board/sqlite`: a board in one file, on Node's `node:sqlite`, for an app on one server. */
import { DatabaseSync } from 'node:sqlite'

import type { Card } from './card.js'
import type { BoardStore } from './store.js'

export interface SqliteBoardStoreOptions {
  /** The database file, created on first use. Its directory must exist. One for each board. */
  readonly path: string
}

/** Cards that outlive the process. Several processes on one machine can share the file. */
export function createSqliteBoardStore({ path }: SqliteBoardStoreOptions): BoardStore {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS board_cards (
      position INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, key TEXT UNIQUE,
      phase TEXT NOT NULL, revision INTEGER NOT NULL, card TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS board_cards_phase ON board_cards (phase, position);`)
  const add = db.prepare(
    `INSERT INTO board_cards (id, key, phase, revision, card) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (key) DO NOTHING`,
  )
  const byId = db.prepare('SELECT card FROM board_cards WHERE id = ?')
  const byKey = db.prepare('SELECT card FROM board_cards WHERE key = ?')
  const all = db.prepare('SELECT card FROM board_cards ORDER BY position')
  const byPhase = db.prepare('SELECT card FROM board_cards WHERE phase = ? ORDER BY position')
  const replace = db.prepare(
    'UPDATE board_cards SET phase = ?, revision = ?, card = ? WHERE id = ? AND revision = ?',
  )

  const cardOf = (row: unknown): Card => JSON.parse((row as { card: string }).card) as Card
  const read = (row: unknown): Card | undefined => (row === undefined ? undefined : cardOf(row))

  /* eslint-disable @typescript-eslint/require-await -- `async` turns a throw of SQLite into a rejection */
  return {
    async insertCard(card) {
      const { id, key = null, phase, revision } = card
      const created = add.run(id, key, phase, revision, JSON.stringify(card)).changes === 1
      return { card: (created ? undefined : read(byKey.get(key))) ?? card, created }
    },
    getCard: async (id) => read(byId.get(id)),
    listCards: async ({ phase } = {}) =>
      (phase === undefined ? all.all() : byPhase.all(phase)).map(cardOf),
    replaceCard: async ({ id, revision }, next) =>
      replace.run(next.phase, next.revision, JSON.stringify(next), id, revision).changes === 1,
  }
  /* eslint-enable @typescript-eslint/require-await */
}
