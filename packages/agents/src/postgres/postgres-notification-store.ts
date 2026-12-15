// Notifications into a session (`createNotificationCenter`) kept in PostgreSQL, so a notification
// recorded by one replica is delivered, retried or discarded by any other.
import type { NotificationRecord, NotificationStore } from '../control/notification-store.js'

import {
  isValidTableName,
  migrationOnce,
  type PostgresMigrationTrack,
  quotedNames,
} from './migrations.js'
import type { PostgresPool } from './postgres-pool.js'
import { PostgresStoreError, type PostgresStoreOperation } from './postgres-store-error.js'

const DEFAULT_TABLE = 'loopzero_notifications'

const NOTIFICATION_TRACK: PostgresMigrationTrack = {
  family: 'notifications',
  migrations: [
    {
      version: 1,
      name: 'notifications',
      statements: (t) => [
        `CREATE TABLE ${t} (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, idempotency_key TEXT, status TEXT NOT NULL, attempts INTEGER NOT NULL, not_before TIMESTAMPTZ, lease_token TEXT, lease_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL, record JSONB NOT NULL)`,
        `CREATE UNIQUE INDEX ON ${t} (session_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
        `CREATE INDEX ON ${t} (status, not_before)`,
        `CREATE INDEX ON ${t} (session_id, created_at)`,
      ],
    },
  ],
}

/** A record as JSON: dates as ISO strings. */
type StoredRecord = Omit<NotificationRecord, 'createdAt' | 'notBefore' | 'deliveredAt'> & {
  createdAt: string
  notBefore?: string
  deliveredAt?: string
}

function toStored(record: NotificationRecord): StoredRecord {
  const { createdAt, notBefore, deliveredAt, ...rest } = record
  return {
    ...rest,
    createdAt: createdAt.toISOString(),
    ...(notBefore === undefined ? {} : { notBefore: notBefore.toISOString() }),
    ...(deliveredAt === undefined ? {} : { deliveredAt: deliveredAt.toISOString() }),
  }
}

function fromStored(stored: StoredRecord): NotificationRecord {
  const { createdAt, notBefore, deliveredAt, ...rest } = stored
  return {
    ...rest,
    createdAt: new Date(createdAt),
    ...(notBefore === undefined ? {} : { notBefore: new Date(notBefore) }),
    ...(deliveredAt === undefined ? {} : { deliveredAt: new Date(deliveredAt) }),
  }
}

/** A notification store over PostgreSQL. */
export interface PostgresNotificationStore extends NotificationStore {
  /** Apply the migrations now, so a host can refuse its start on a database it cannot use. */
  ready(): Promise<void>
}

/**
 * Notifications in one PostgreSQL table (default `loopzero_notifications`). The pair
 * (`session_id`, `idempotency_key`) is unique, so two replicas inserting the same key keep one row.
 */
export function createPostgresNotificationStore(
  pool: PostgresPool,
  options: { readonly table?: string } = {},
): PostgresNotificationStore {
  const table = options.table ?? DEFAULT_TABLE
  if (!isValidTableName(table)) throw PostgresStoreError.invalidTable(table)
  const ident = quotedNames(table).table
  const migrate = migrationOnce(pool, table, NOTIFICATION_TRACK)
  const ready = (): Promise<void> => PostgresStoreError.wrap('migrate', table, migrate)

  async function rows(
    operation: PostgresStoreOperation,
    sql: string,
    params: unknown[],
  ): Promise<NotificationRecord[]> {
    await ready()
    const result = await PostgresStoreError.wrap(operation, table, () =>
      pool.query<{ record: StoredRecord }>(sql, params),
    )
    return result.rows.map((row) => fromStored(row.record))
  }

  return {
    ready,
    get: async (id) => (await rows('read', `SELECT record FROM ${ident} WHERE id = $1`, [id]))[0],
    async insert(record) {
      const inserted = (
        await rows(
          'record',
          `INSERT INTO ${ident} (id, session_id, idempotency_key, status, attempts, not_before, created_at, record) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) ON CONFLICT (session_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING record`,
          [
            record.id,
            record.sessionId,
            record.idempotencyKey ?? null,
            record.status,
            record.attempts,
            record.notBefore?.toISOString() ?? null,
            record.createdAt.toISOString(),
            JSON.stringify(toStored(record)),
          ],
        )
      ).at(0)
      if (inserted !== undefined) return { record, created: true }
      const first = (
        await rows(
          'read',
          `SELECT record FROM ${ident} WHERE session_id = $1 AND idempotency_key = $2`,
          [record.sessionId, record.idempotencyKey ?? null],
        )
      ).at(0)
      if (first === undefined) {
        throw new PostgresStoreError(
          'record',
          table,
          `notification ${record.id} was neither inserted nor found`,
        )
      }
      return { record: first, created: false }
    },
    async claim(id, { token, now, until }) {
      const claimed = (
        await rows(
          'record',
          `UPDATE ${ident} SET attempts = attempts + 1, lease_token = $2, lease_until = $4, record = jsonb_set(record, '{attempts}', to_jsonb(attempts + 1)) WHERE id = $1 AND status = 'pending' AND (lease_until IS NULL OR lease_until <= $3) RETURNING record`,
          [id, token, now.toISOString(), until.toISOString()],
        )
      ).at(0)
      return claimed
    },
    async renew(id, token, until) {
      const renewed = await rows(
        'record',
        `UPDATE ${ident} SET lease_until = $3 WHERE id = $1 AND lease_token = $2 RETURNING record`,
        [id, token, until.toISOString()],
      )
      return renewed.length > 0
    },
    async settle(id, token, result) {
      const patch = {
        ...result,
        ...('deliveredAt' in result ? { deliveredAt: result.deliveredAt.toISOString() } : {}),
        ...('notBefore' in result ? { notBefore: result.notBefore?.toISOString() } : {}),
      }
      const settled = (
        await rows(
          'record',
          `UPDATE ${ident} SET status = $3, lease_token = NULL, lease_until = NULL, attempts = COALESCE(($4::jsonb->>'attempts')::int, attempts), not_before = COALESCE(($4::jsonb->>'notBefore')::timestamptz, not_before), record = record || $4::jsonb WHERE id = $1 AND lease_token = $2 RETURNING record`,
          [id, token, result.status, JSON.stringify(patch)],
        )
      ).at(0)
      return settled
    },
    async discard(id, now) {
      const discarded = (
        await rows(
          'record',
          `UPDATE ${ident} SET status = 'discarded', record = jsonb_set(record, '{status}', '"discarded"') WHERE id = $1 AND status = 'pending' AND (lease_until IS NULL OR lease_until <= $2) RETURNING record`,
          [id, now.toISOString()],
        )
      ).at(0)
      return discarded
    },
    list: (sessionId) =>
      rows('read', `SELECT record FROM ${ident} WHERE session_id = $1 ORDER BY created_at, id`, [
        sessionId,
      ]),
    listDue: (now) =>
      rows(
        'read',
        `SELECT record FROM ${ident} WHERE status = 'pending' AND (lease_until IS NULL OR lease_until <= $1) AND (not_before IS NULL OR not_before <= $1) ORDER BY created_at, id`,
        [now.toISOString()],
      ),
  }
}
