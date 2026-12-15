// One contract for every `NotificationStore` backend: in memory and PostgreSQL run the same cases.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createInMemoryNotificationStore,
  type NotificationRecord,
  type NotificationStore,
} from '../../src/control/notification-store.js'
import { createPostgresNotificationStore } from '../../src/postgres-entry.js'

import { openTestDatabase, POSTGRES_URL, type TestDatabase } from './postgres-test-database.js'

function record(id: string, extra: Partial<NotificationRecord> = {}): NotificationRecord {
  return {
    id,
    sessionId: 'owner-1',
    kind: 'ci',
    body: 'build 42 failed',
    priority: 'medium',
    createdAt: new Date('2026-12-14T10:00:00.000Z'),
    status: 'pending',
    attempts: 0,
    ...extra,
  }
}

interface Backend {
  readonly name: string
  readonly skip: boolean
  open(): Promise<NotificationStore>
  close(): Promise<void>
}

let database: TestDatabase | undefined
const backends: Backend[] = [
  {
    name: 'in memory',
    skip: false,
    open: () => Promise.resolve(createInMemoryNotificationStore()),
    close: () => Promise.resolve(),
  },
  {
    name: 'postgres',
    skip: POSTGRES_URL === undefined,
    async open() {
      database = openTestDatabase()
      return createPostgresNotificationStore(database.pool, {
        table: database.table('notifications'),
      })
    },
    async close() {
      await database?.close()
      database = undefined
    },
  },
]

for (const backend of backends) {
  describe.skipIf(backend.skip)(`NotificationStore on ${backend.name}`, () => {
    let store: NotificationStore

    beforeEach(async () => {
      store = await backend.open()
    })
    afterEach(async () => {
      await backend.close()
    })

    it('reads back a record with its dates', async () => {
      const notBefore = new Date('2026-12-14T11:00:00.000Z')
      await store.insert(record('n1', { notBefore }))

      const read = await store.get('n1')

      expect(read).toEqual(record('n1', { notBefore }))
    })

    it('keeps one record for two parallel inserts with the same idempotency key', async () => {
      const [a, b] = await Promise.all([
        store.insert(record('n1', { idempotencyKey: 'build-42' })),
        store.insert(record('n2', { idempotencyKey: 'build-42' })),
      ])

      expect([a, b].filter((r) => r.created)).toHaveLength(1)
      expect(a.record.id).toBe(b.record.id)
      expect(await store.list('owner-1')).toHaveLength(1)
    })

    const NOW = new Date('2026-12-14T12:00:00.000Z')
    const SOON = new Date('2026-12-14T12:01:00.000Z')
    const LATER = new Date('2026-12-14T12:02:00.000Z')

    it('lets only one of two parallel claims through', async () => {
      await store.insert(record('n1'))

      const claims = await Promise.all([
        store.claim('n1', { token: 'a', now: NOW, until: SOON }),
        store.claim('n1', { token: 'b', now: NOW, until: SOON }),
      ])

      expect(claims.filter((c) => c !== undefined)).toHaveLength(1)
      expect((await store.get('n1'))?.attempts).toBe(1)
    })

    it('lists only pending records that are due and not held by a lease', async () => {
      await store.insert(record('due'))
      await store.insert(record('later', { notBefore: LATER }))
      await store.insert(record('held'))
      await store.insert(record('done', { status: 'delivered' }))
      await store.claim('held', { token: 'a', now: NOW, until: LATER })

      const due = await store.listDue(SOON)

      expect(due.map((r) => r.id)).toEqual(['due'])
    })

    it('keeps a record held past its first lease once it is renewed', async () => {
      await store.insert(record('n1'))
      await store.claim('n1', { token: 'a', now: NOW, until: SOON })

      const renewed = await store.renew('n1', 'a', LATER)

      expect(renewed).toBe(true)
      expect(await store.claim('n1', { token: 'b', now: SOON, until: LATER })).toBeUndefined()
    })

    it('ignores the result of a worker whose lease another one took over', async () => {
      await store.insert(record('n1'))
      await store.claim('n1', { token: 'old', now: NOW, until: SOON })
      await store.claim('n1', { token: 'new', now: SOON, until: LATER })

      const late = await store.settle('n1', 'old', { status: 'failed', lastError: 'too late' })

      expect(late).toBeUndefined()
      expect(await store.renew('n1', 'old', LATER)).toBe(false)
      expect(await store.get('n1')).toEqual(record('n1', { attempts: 2 }))
    })

    it('writes the result of an attempt and keeps the rest', async () => {
      await store.insert(record('n1'))
      await store.claim('n1', { token: 'a', now: NOW, until: SOON })

      await store.settle('n1', 'a', {
        status: 'delivered',
        deliveredVia: 'turn',
        deliveredAt: NOW,
      })

      expect(await store.get('n1')).toEqual(
        record('n1', { status: 'delivered', attempts: 1, deliveredVia: 'turn', deliveredAt: NOW }),
      )
      expect(await store.listDue(LATER)).toEqual([])
    })

    it('makes a record whose attempt failed due again at once', async () => {
      await store.insert(record('n1'))
      await store.claim('n1', { token: 'a', now: NOW, until: LATER })

      await store.settle('n1', 'a', { status: 'pending', lastError: 'provider down' })

      expect(await store.listDue(NOW)).toEqual([
        record('n1', { attempts: 1, lastError: 'provider down' }),
      ])
    })

    it('holds a record back to a date and gives the attempt back', async () => {
      await store.insert(record('n1'))
      await store.claim('n1', { token: 'a', now: NOW, until: LATER })

      await store.settle('n1', 'a', { status: 'pending', attempts: 0, notBefore: LATER })

      expect(await store.listDue(SOON)).toEqual([])
      expect(await store.listDue(LATER)).toEqual([record('n1', { notBefore: LATER })])
      await store.claim('n1', { token: 'b', now: LATER, until: LATER })
      expect((await store.get('n1'))?.attempts).toBe(1)
    })

    it('discards a pending record and refuses one that is held', async () => {
      await store.insert(record('free'))
      await store.insert(record('held'))
      await store.claim('held', { token: 'a', now: NOW, until: LATER })

      const free = await store.discard('free', SOON)
      const held = await store.discard('held', SOON)

      expect(free?.status).toBe('discarded')
      expect(held).toBeUndefined()
      expect((await store.get('held'))?.status).toBe('pending')
    })
  })
}
