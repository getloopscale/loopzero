// #1640 — `loopclaw state port --to postgres://...`: copy the stores that have a PostgreSQL schema
// from the files to the target. Today that is the scheduled jobs; sessions stay in their files.
import { copyJobs, createPostgresJobStore, JobCopyError } from 'loopzero-agents/postgres'

import { loadConfiguration } from './config-file.js'
import { type DatabaseDeps, openDatabasePool, readDatabaseSetting, SCHEDULE_TABLE } from './database-setting.js'
import { resolveInstance } from './instance.js'
import { loadScheduleStore } from './scheduler/scheduler-wiring.js'

/** A port the command refuses: a target that already holds rows and was not forced, or nothing to port. */
export class StatePortRefusal extends Error {}

export interface PortedStore {
  readonly store: string
  readonly rows: number
}

export async function portState(
  source: NodeJS.ProcessEnv,
  homeDir: string,
  to: string,
  force: boolean,
  deps: DatabaseDeps = {},
): Promise<PortedStore[]> {
  const env: NodeJS.ProcessEnv = { ...source }
  loadConfiguration(env, homeDir)
  if (readDatabaseSetting(env).engine === 'postgres')
    throw new StatePortRefusal('LOOPCLAW_DATABASE already selects PostgreSQL: there is no file state to port from')
  const target = readDatabaseSetting({ LOOPCLAW_DATABASE: to })
  if (target.engine !== 'postgres') throw new StatePortRefusal('--to must be a postgres:// URL')
  const instance = resolveInstance(env, { homeDir })
  const workspace = (instance.workspace ?? env.LOOPCLAW_WORKSPACE ?? '').trim()
  if (workspace === '') throw new StatePortRefusal('LOOPCLAW_WORKSPACE is unset: there is no state to port')
  const from = loadScheduleStore(workspace)
  const pool = openDatabasePool(target.dsn, deps)
  try {
    const rows = await copyJobs(from, await createPostgresJobStore(pool, { table: SCHEDULE_TABLE }), { force })
    return [{ store: 'schedules', rows }]
  } catch (error) {
    if (error instanceof JobCopyError) {
      throw new StatePortRefusal(
        `the target already holds ${String(error.existing)} loopclaw schedule rows; pass --force to copy over them`,
      )
    }
    throw error
  } finally {
    await pool.end()
  }
}
