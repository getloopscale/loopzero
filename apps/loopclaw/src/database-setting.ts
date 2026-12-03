// #1565, OC-131: `LOOPCLAW_DATABASE`: which backend keeps the stores that have a PostgreSQL schema
// (the scheduled jobs and the exec approval receipts). The stores and the driver loading are the
// framework's (`loopzero-agents/postgres`); this file only reads the setting and names the tables.
import { openPostgresPool, type PostgresPool } from 'loopzero-agents/postgres'

import { LoopClawConfigError } from './control-plane/errors.js'

/** `LOOPCLAW_DATABASE`: unset, `sqlite` or `files` keep the files; a `postgres://` URL selects PostgreSQL. */
export type DatabaseSetting =
  | { readonly engine: 'files' }
  | { readonly engine: 'postgres'; readonly dsn: string }

export function readDatabaseSetting(env: Readonly<Record<string, string | undefined>>): DatabaseSetting {
  const raw = env.LOOPCLAW_DATABASE?.trim()
  if (raw === undefined || raw === '' || raw === 'sqlite' || raw === 'files') return { engine: 'files' }
  if (/^postgres(ql)?:\/\//i.test(raw)) {
    try {
      new URL(raw)
    } catch {
      throw new LoopClawConfigError('LOOPCLAW_DATABASE is not a valid postgres:// URL', { variable: 'LOOPCLAW_DATABASE' })
    }
    return { engine: 'postgres', dsn: raw }
  }
  throw new LoopClawConfigError('LOOPCLAW_DATABASE must be sqlite, files, or a postgres:// URL', { variable: 'LOOPCLAW_DATABASE' })
}

/** The values of the setting that must never reach a log line: the whole URL and its password. */
export function databaseSecrets(setting: DatabaseSetting): string[] {
  if (setting.engine !== 'postgres') return []
  const password = new URL(setting.dsn).password
  return [setting.dsn, ...(password === '' ? [] : [password, decodeURIComponent(password)])]
}

/** The pool LoopClaw's stores share; `end` closes it. */
export type DatabasePool = PostgresPool & { end(): Promise<void> }

/** Test seam: how the pool for a `postgres://` URL is opened. Default: the framework's `openPostgresPool`. */
export interface DatabaseDeps {
  readonly openPool?: (dsn: string) => DatabasePool
}

/** The table of the scheduled jobs (its migrations are kept in `loopclaw_schedules_migrations`). */
export const SCHEDULE_TABLE = 'loopclaw_schedules'
/** The table of the exec approval receipts that `loopclaw audit` reads. */
export const RECEIPTS_TABLE = 'loopclaw_approval_receipts'

/** The pool for `dsn`. The driver loads on the first query, so nothing connects here. */
export function openDatabasePool(dsn: string, deps: DatabaseDeps = {}): DatabasePool {
  return (deps.openPool ?? openPostgresPool)(dsn)
}
