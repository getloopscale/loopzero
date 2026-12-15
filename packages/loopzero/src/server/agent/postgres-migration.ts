/** What the PostgreSQL stores of the agent routes share: the table prefix and the first-use migration. */
import { isConcurrentDdlRace } from '../storage/concurrent-ddl.js'

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,40}$/

/** Refuses a table prefix that could not be spliced into SQL as it is. `store` names it in the error. */
export function checkedPrefix(store: string, prefix: string): string {
  if (!IDENTIFIER.test(prefix)) {
    throw new Error(
      `${store}: tablePrefix must be a lowercase SQL identifier of at most 41 characters (letters, digits, _), got "${prefix}"`,
    )
  }
  return prefix
}

const MAX_MIGRATE_ATTEMPTS = 3

/**
 * Instances booting together create the same tables at once, and the losers of that race fail with
 * a unique violation; they run the migration again and find the tables the winner made.
 */
async function migrateRacing(migrate: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate()
      return
    } catch (error) {
      if (attempt >= MAX_MIGRATE_ATTEMPTS || !isConcurrentDdlRace(error)) throw error
    }
  }
}

/** Run a migration once per store; a failed one is retried on the next call. */
export function once(migrate: () => Promise<void>): () => Promise<void> {
  let done: Promise<void> | undefined
  return () => {
    done ??= migrateRacing(migrate).catch((error: unknown) => {
      done = undefined
      throw error
    })
    return done
  }
}
