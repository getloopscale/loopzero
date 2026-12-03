// A PostgreSQL-backed `JobStore`: the same contract as the file store, over a pool the caller owns.
// No driver is imported here; the caller passes a `pg` `Pool` (or opens one with `openPostgresPool`).
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import {
  applyPostgresMigrations,
  isValidTableName,
  type PostgresMigrationTrack,
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
  quotedNames,
} from '../postgres/migrations.js'
import type { PostgresPool } from '../postgres/postgres-pool.js'

import { readJob, ScheduleStoreError, type JobStore, type ScheduledJob } from './job-store.js'

/**
 * The pool the store needs: single statements, plus `connect` for the migrations, which run in one
 * transaction. A `pg` `Pool` satisfies it.
 *
 * @deprecated Use `PostgresPool` from `loopzero-agents/postgres`; this is the same type.
 */
export type SqlPool = PostgresPool

/** `copyJobs` refused a target that already holds jobs. Not retryable: pass `force` or empty it. */
export class JobCopyError extends LoopZeroAgentError {
  override readonly name = 'JobCopyError'
  /** How many jobs the target already holds. */
  readonly existing: number

  constructor(existing: number) {
    super(
      `the target store already holds ${String(existing)} job(s); pass { force: true } to overwrite`,
      { code: 'SCHEDULE_COPY_TARGET_NOT_EMPTY', isRetryable: false },
    )
    this.existing = existing
  }
}

/** `copyJobs` was given a target that cannot take the copy as one atomic write. Not retryable. */
export class JobCopyUnsupportedError extends LoopZeroAgentError {
  override readonly name = 'JobCopyUnsupportedError'

  constructor() {
    super(
      'the target store cannot take a copy atomically; use a store with an atomic putMany (createJobStore or createPostgresJobStore)',
      { code: 'SCHEDULE_COPY_TARGET_UNSUPPORTED', isRetryable: false },
    )
  }
}

const DEFAULT_TABLE = 'loopzero_schedule_jobs'

/**
 * The job store's schema history (OC-131). Version 1 is `IF NOT EXISTS` on purpose: it adopts a
 * table created before the store kept a ledger, so upgrading never asks for a manual step.
 */
const JOB_STORE_TRACK: PostgresMigrationTrack = {
  family: 'schedule jobs',
  migrations: [
    {
      version: 1,
      name: 'schedule_jobs',
      statements: (t) => [
        `CREATE TABLE IF NOT EXISTS ${t} (id text PRIMARY KEY, job jsonb NOT NULL)`,
      ],
    },
  ],
}

/**
 * Open a job store over `pool`: brings the table up to date through its migration track (ledger
 * `<table>_migrations`) and loads every row (each validated like a file-store job; a bad row raises
 * {@link ScheduleStoreError} naming the table and job id). Reads are served from memory loaded at
 * open, so replicas do not see each other's later writes until they reopen. Writes run one after
 * another, and memory changes only after the database accepted the write. A schema newer than this
 * release, or one whose migrations differ, raises `PostgresSchemaTooNewError` or
 * `PostgresSchemaDriftError` before anything is read.
 */
export async function createPostgresJobStore(
  pool: PostgresPool,
  options: { table?: string } = {},
): Promise<JobStore> {
  const table = options.table ?? DEFAULT_TABLE
  if (!isValidTableName(table)) {
    throw new ScheduleStoreError(
      table,
      'invalid table name (lowercase letters, digits and underscores, at most 52 characters, not starting with a digit)',
    )
  }
  const ident = quotedNames(table).table
  const upsert = `INSERT INTO ${ident} (id, job) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO UPDATE SET job = EXCLUDED.job`

  const jobs = new Map<string, ScheduledJob>()
  let rows: { id: string; job: unknown }[]
  try {
    await applyPostgresMigrations(pool, table, JOB_STORE_TRACK)
    rows = (await pool.query<{ id: string; job: unknown }>(`SELECT id, job FROM ${ident}`)).rows
  } catch (error) {
    if (error instanceof PostgresSchemaTooNewError || error instanceof PostgresSchemaDriftError)
      throw error
    throw new ScheduleStoreError(
      table,
      `database unreachable (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    )
  }
  for (const row of rows) {
    const job = readJob(table, row.job, `job ${row.id}`)
    if (job.id !== row.id) {
      throw new ScheduleStoreError(
        table,
        `row ${row.id} holds job ${job.id}; the row id and the job id must match`,
      )
    }
    jobs.set(job.id, job)
  }

  let chain: Promise<unknown> = Promise.resolve()
  const serialized = <T>(mutation: () => Promise<T>): Promise<T> => {
    const done = chain.then(mutation)
    chain = done.catch(() => undefined)
    return done
  }

  const store: JobStore = {
    list: () => [...jobs.values()],
    get: (id) => jobs.get(id),
    put: (job) =>
      serialized(async () => {
        await pool.query(upsert, [job.id, JSON.stringify(job)])
        jobs.set(job.id, job)
      }),
    remove: (id) =>
      serialized(async () => {
        await pool.query(`DELETE FROM ${ident} WHERE id = $1`, [id])
        return jobs.delete(id)
      }),
    setPreviousOutput: (id, text) =>
      serialized(async () => {
        const held = jobs.get(id)
        if (held === undefined) return false
        const next = { ...held, previousOutput: text }
        await pool.query(upsert, [id, JSON.stringify(next)])
        jobs.set(id, next)
        return true
      }),
    setNextRunAt: (id, at) =>
      serialized(async () => {
        const held = jobs.get(id)
        if (held === undefined) return false
        const next = { ...held, nextRunAt: at }
        await pool.query(upsert, [id, JSON.stringify(next)])
        jobs.set(id, next)
        return true
      }),
  }

  store.putMany = (batch, guard) =>
    serialized(async () => {
      guard?.(jobs.size)
      if (batch.length === 0) return
      // One statement is atomic: all rows land or none do. The batch travels as a single JSON
      // array parameter, so the count stays at 1 however many jobs there are (the protocol caps
      // a statement at 65,535 parameters).
      await pool.query(
        `INSERT INTO ${ident} (id, job) SELECT e->>'id', e FROM jsonb_array_elements($1::jsonb) AS e ON CONFLICT (id) DO UPDATE SET job = EXCLUDED.job`,
        [JSON.stringify(batch)],
      )
      for (const job of batch) jobs.set(job.id, job)
    })
  return store
}

/**
 * Copy every job of `from` into `to` and resolve the count. A non-empty target raises
 * {@link JobCopyError} unless `force`. The copy goes through the target's atomic
 * `putMany` (both built-in stores have it); a target without one raises
 * {@link JobCopyUnsupportedError} before anything is written.
 */
export async function copyJobs(
  from: JobStore,
  to: JobStore,
  options: { force: boolean },
): Promise<number> {
  const existing = to.list().length
  if (existing > 0 && !options.force) throw new JobCopyError(existing)
  if (to.putMany === undefined) throw new JobCopyUnsupportedError()
  const batch = from.list()
  // The count is checked again inside the target's serialized writes, so a put queued before this
  // copy cannot slip in between the check and the write.
  await to.putMany(
    batch,
    options.force
      ? undefined
      : (held) => {
          if (held > 0) throw new JobCopyError(held)
        },
  )
  return batch.length
}
