// A real PostgreSQL for the store contract suites. `POSTGRES_URL` points at it (the variable the
// framework's other real-database suites read); without it the PostgreSQL legs are skipped and the
// file and in-memory legs still run. Each test gets tables of its own, dropped afterwards.
import { randomBytes } from 'node:crypto'

import { openPostgresPool, type PostgresPool } from '../../src/postgres-entry.js'

export const POSTGRES_URL = process.env.POSTGRES_URL

export interface TestDatabase {
  readonly pool: PostgresPool
  /** A table name nobody else uses; it and its ledger are dropped by `close`. */
  table(prefix: string): string
  close(): Promise<void>
}

/** Open the pool through the package's own opener, so these suites load `pg` the way an app does. */
export function openTestDatabase(): TestDatabase {
  if (POSTGRES_URL === undefined) throw new Error('POSTGRES_URL is unset')
  const pool = openPostgresPool(POSTGRES_URL)
  const tables: string[] = []
  return {
    pool,
    table(prefix) {
      const name = `${prefix}_${randomBytes(4).toString('hex')}`
      tables.push(name)
      return name
    },
    async close() {
      for (const name of tables) {
        await pool.query(`DROP TABLE IF EXISTS "${name}", "${name}_migrations"`)
      }
      await pool.end()
    },
  }
}
