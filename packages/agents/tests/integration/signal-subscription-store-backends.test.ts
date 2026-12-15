// One contract for every `SignalSubscriptionStore` backend: in memory and PostgreSQL run the same cases.
import { afterEach, describe, expect, it } from 'vitest'

import {
  createInMemorySignalSubscriptionStore,
  type SignalSubscriptionStore,
} from '../../src/control/signal-subscriptions.js'
import { createPostgresSignalSubscriptionStore } from '../../src/postgres-entry.js'

import { openTestDatabase, POSTGRES_URL, type TestDatabase } from './postgres-test-database.js'

let database: TestDatabase | undefined

const backends: readonly {
  readonly name: string
  readonly skip: boolean
  readonly open: () => SignalSubscriptionStore
}[] = [
  { name: 'in memory', skip: false, open: createInMemorySignalSubscriptionStore },
  {
    name: 'postgres',
    skip: POSTGRES_URL === undefined,
    open: () => {
      database = openTestDatabase()
      const table = database.table('signal_subscriptions')
      return createPostgresSignalSubscriptionStore(database.pool, { table })
    },
  },
]

afterEach(async () => {
  await database?.close()
  database = undefined
})

for (const { name, skip, open } of backends) {
  describe.skipIf(skip)(`SignalSubscriptionStore on ${name}`, () => {
    it('lists who follows a resource and what a session follows, in order', async () => {
      const store = open()
      await store.add('rui', 'doc:1')
      await store.add('ana', 'doc:2')
      await store.add('ana', 'doc:1')

      expect(await store.sessionsOf('doc:1')).toEqual(['ana', 'rui'])
      expect(await store.resourcesOf('ana')).toEqual(['doc:1', 'doc:2'])
      expect(await store.sessionsOf('doc:3')).toEqual([])
    })

    it('keeps one subscription for two parallel adds, and removes it once', async () => {
      const store = open()
      await Promise.all([store.add('ana', 'doc:1'), store.add('ana', 'doc:1')])

      expect(await store.sessionsOf('doc:1')).toEqual(['ana'])
      expect(await store.remove('ana', 'doc:1')).toBe(true)
      expect(await store.remove('ana', 'doc:1')).toBe(false)
      expect(await store.sessionsOf('doc:1')).toEqual([])
    })
  })
}
