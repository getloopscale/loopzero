/** `loopzero-board/postgres`: a board in PostgreSQL, through any `pg.Pool`-compatible pool. */
import type { Card } from './card.js'
import type { BoardStore } from './store.js'

export interface PostgresPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

export interface PostgresBoardStoreOptions {
  readonly pool: PostgresPoolLike
  /** Prefix of the table `<prefix>_board_cards`. One for each board. Default `loopzero`. */
  readonly tablePrefix?: string
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,36}$/

/** Cards every instance on the same database shares. Creates its table on first use. */
export function createPostgresBoardStore(options: PostgresBoardStoreOptions): BoardStore {
  const { pool, tablePrefix: prefix = 'loopzero' } = options
  if (!IDENTIFIER.test(prefix)) {
    throw new TypeError(
      `tablePrefix must be a lowercase SQL identifier of at most 37 characters, got "${prefix}"`,
    )
  }
  const cards = `${prefix}_board_cards`

  let migrated: Promise<unknown> | undefined
  const query = async (text: string, values: unknown[]): Promise<Card[]> => {
    // One query string without parameters is one transaction, so the lock holds until the table exists.
    migrated ??= pool.query(
      `SELECT pg_advisory_xact_lock(hashtext('${cards}'));
       CREATE TABLE IF NOT EXISTS ${cards} (
         position BIGINT GENERATED ALWAYS AS IDENTITY, id TEXT PRIMARY KEY, key TEXT UNIQUE,
         phase TEXT NOT NULL, revision INTEGER NOT NULL, card JSONB NOT NULL);
       CREATE INDEX IF NOT EXISTS ${cards}_phase ON ${cards} (phase, position);`,
    )
    try {
      await migrated
    } catch (error) {
      migrated = undefined
      throw error
    }
    return ((await pool.query(text, values)).rows as { card: Card }[]).map(({ card }) => card)
  }

  return {
    async insertCard(card) {
      const { id, key = null, phase, revision } = card
      const inserted = (
        await query(
          `INSERT INTO ${cards} (id, key, phase, revision, card) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (key) DO NOTHING RETURNING card`,
          [id, key, phase, revision, JSON.stringify(card)],
        )
      ).at(0)
      if (inserted) return { card: inserted, created: true }
      const same = await query(`SELECT card FROM ${cards} WHERE key = $1`, [key])
      return { card: same.at(0) ?? card, created: false }
    },
    getCard: async (id) => (await query(`SELECT card FROM ${cards} WHERE id = $1`, [id])).at(0),
    listCards: ({ phase = null }: { phase?: string | null } = {}) =>
      query(`SELECT card FROM ${cards} WHERE ($1::text IS NULL OR phase = $1) ORDER BY position`, [
        phase,
      ]),
    async replaceCard({ id, revision }, next) {
      const replaced = await query(
        `UPDATE ${cards} SET phase = $3, revision = $4, card = $5::jsonb
         WHERE id = $1 AND revision = $2 RETURNING card`,
        [id, revision, next.phase, next.revision, JSON.stringify(next)],
      )
      return replaced.length > 0
    },
  }
}
