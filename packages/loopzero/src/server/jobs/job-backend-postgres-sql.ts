/**
 * The statements `PostgresJobBackend.dequeue` runs to lease jobs, kept apart from the backend so
 * each stays readable. Both are written for pg-mem too, which runs the backend in the default
 * suite: no correlated subquery and no window function.
 */

/** A row the lease statement returns. */
export interface LeasedRow {
  id: string
  name: string
  input: unknown
  attempts: number
  max_attempts: number
  traceparent: string | null
  locked_until: Date | string
  lease_token: string
  concurrency_key: string | null
}

/** A job taken into a batch under its leader's lease. */
export interface BatchMemberRow {
  id: string
  input: unknown
  available_at: Date | string
  created_at: Date | string
}

/**
 * Leases up to `$1` jobs for `$2` seconds under token `$3`; the retry ceilings are bound from `$4`.
 *
 * A job with a concurrency key is leased only when it is the oldest available unfinished job of
 * its name and key and no lease holds the key, which also keeps two jobs of one key out of one
 * dequeue. A name cannot contain '|', so `name || '|' || key` does not collide. The lease writes
 * `running_key`, unique per name: a worker that picked another job of the key in the same instant
 * fails with a unique violation, and the caller treats that dequeue as empty.
 */
export function leaseSql(table: string, expiredLastLease: string): string {
  return `UPDATE ${table}
         SET locked_until = NOW() + ($2 || ' seconds')::interval,
             attempts = attempts + 1,
             leased_at = COALESCE(leased_at, NOW()),
             lease_token = $3,
             held_from = NULL,
             batch_leader = NULL,
             running_key = concurrency_key
         WHERE id = ANY(ARRAY(
           SELECT id FROM ${table}
           WHERE (locked_until IS NULL OR locked_until < NOW())
             AND available_at <= NOW()
             AND failed_at IS NULL
             AND completed_at IS NULL
             AND NOT (${expiredLastLease})
             AND (concurrency_key IS NULL OR (
               NOT ((name || '|' || concurrency_key) = ANY(ARRAY(
                 SELECT name || '|' || running_key FROM ${table} WHERE running_key IS NOT NULL
               )))
               AND id = ANY(ARRAY(
                 SELECT DISTINCT ON (name, concurrency_key) id FROM ${table}
                 WHERE concurrency_key IS NOT NULL AND failed_at IS NULL AND completed_at IS NULL
                   AND available_at <= NOW()
                 ORDER BY name, concurrency_key, available_at, created_at, id
               ))
             ))
           ORDER BY available_at ASC, created_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED
         ))
         RETURNING id, name, input, attempts, max_attempts, traceparent, locked_until, lease_token,
                   concurrency_key`
}

/**
 * Takes, under the leader's lease, the free jobs of name `$1` and key `$2` other than the leader
 * `$3`: lock until `$4`, token `$5`, at most `$6` of them.
 */
export function batchSql(table: string): string {
  return `UPDATE ${table}
    SET locked_until = $4::timestamptz, attempts = attempts + 1,
        leased_at = COALESCE(leased_at, NOW()), lease_token = $5, held_from = NULL,
        batch_leader = $3
    WHERE id = ANY(ARRAY(
      SELECT id FROM ${table}
      WHERE name = $1 AND concurrency_key = $2 AND id <> $3
        AND (locked_until IS NULL OR locked_until < NOW())
        AND available_at <= NOW() AND failed_at IS NULL AND completed_at IS NULL
      ORDER BY available_at ASC, created_at ASC
      LIMIT $6
      FOR UPDATE SKIP LOCKED
    ))
    RETURNING id, input, available_at, created_at`
}

/** The order jobs became available, then the order they were enqueued. */
export function oldestFirst(a: BatchMemberRow, b: BatchMemberRow): number {
  return (
    new Date(a.available_at).getTime() - new Date(b.available_at).getTime() ||
    new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )
}

/**
 * The columns and indexes behind concurrency keys, kept idempotency keys and batches, added to a
 * table created by an earlier version. Each statement is idempotent.
 *
 * - `concurrency_key` is the key a job was enqueued with, and `running_key` holds it while a lease
 *   holds the job, under a unique index, so a second worker cannot lease another job of the key
 *   even when both pick one in the same instant.
 * - A finished job whose idempotency key is kept stays as a completed row until `key_kept_until`.
 * - `batch_leader` is the job whose lease holds this one as part of its batch.
 */
export function concurrencyAndKeptKeyMigrations(table: string): string[] {
  return [
    ...[
      'concurrency_key TEXT',
      'running_key TEXT',
      'keep_key_seconds INT',
      'completed_at TIMESTAMPTZ',
      'key_kept_until TIMESTAMPTZ',
      'batch_leader TEXT',
    ].map((column) => `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column}`),
    `CREATE UNIQUE INDEX IF NOT EXISTS ${table}_running_key_idx
     ON ${table} (name, running_key) WHERE running_key IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS ${table}_concurrency_key_idx
     ON ${table} (name, concurrency_key) WHERE concurrency_key IS NOT NULL`,
    `CREATE INDEX IF NOT EXISTS ${table}_key_kept_until_idx
     ON ${table} (key_kept_until) WHERE completed_at IS NOT NULL`,
  ]
}
