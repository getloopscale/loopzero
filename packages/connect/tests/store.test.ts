import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { type ConnectionStore, createInMemoryConnectionStore } from '../src/index.js'
import { createPostgresConnectionStore } from '../src/postgres.js'
import { createSqliteConnectionStore } from '../src/sqlite.js'

const connection = (userId: string, sealed = 'one', provider = 'mail') => ({
  userId,
  provider,
  sealed,
  connectedAt: 1_790_000_000_000,
})
const attempt = (state: string, expiresAt = Date.now() + 60_000) => ({
  state,
  userId: 'ana',
  provider: 'mail',
  sealed: 'sealed',
  returnTo: 'https://app.example/',
  expiresAt,
})

function describeStore(name: string, open: () => ConnectionStore): void {
  describe(name, () => {
    it("keeps each user's connections apart", async () => {
      const store = open()
      await store.saveConnection(connection('ana'))
      await store.saveConnection(connection('ana', 'x', 'calendar'))
      await store.saveConnection(connection('bia', 'two'))
      await store.saveConnection(connection('bia', 'three'))

      expect(await store.getConnection('ana', 'mail')).toEqual(connection('ana'))
      expect(await store.getConnection('bia', 'mail')).toEqual(connection('bia', 'three'))
      expect(await store.getConnection('bia', 'calendar')).toBeUndefined()
      const providers = (await store.listConnections('ana')).map(({ provider }) => provider)
      expect(providers).toEqual(['calendar', 'mail'])
    })

    it('returns an attempt to one caller', async () => {
      const store = open()
      await store.saveAttempt(attempt('s1'))

      const taken = await Promise.all([1, 2, 3].map(() => store.takeAttempt('s1')))
      expect(taken.filter(Boolean)).toHaveLength(1)
      expect(taken.find(Boolean)).toMatchObject({ state: 's1', userId: 'ana' })
    })

    it('forgets attempts that are too old when another starts', async () => {
      const store = open()
      await store.saveAttempt(attempt('old', Date.now() - 1))
      await store.saveAttempt(attempt('new'))

      expect(await store.takeAttempt('old')).toBeUndefined()
      expect(await store.takeAttempt('new')).toBeDefined()
    })

    it('is held by one caller at a time, until it is let go or the time passes', async () => {
      const store = open()
      await store.saveConnection(connection('ana'))

      const held = await Promise.all(
        [1, 2, 3].map(() => store.holdConnection('ana', 'mail', 100, 200)),
      )
      expect(held.filter(Boolean)).toEqual([connection('ana')])
      expect(await store.holdConnection('ana', 'mail', 200, 300)).toBeDefined()
      expect(await store.holdConnection('ana', 'mail', 201, 300)).toBeUndefined()
      await store.releaseConnection('ana', 'mail')
      expect(await store.holdConnection('ana', 'mail', 201, 300)).toBeDefined()
      expect(await store.holdConnection('bia', 'mail', 201, 300)).toBeUndefined()
    })

    it('replaces and deletes only what the caller read', async () => {
      const store = open()
      await store.saveConnection(connection('ana'))
      await store.holdConnection('ana', 'mail', 100, 200)
      await store.replaceSealed('ana', 'mail', 'other', 'two')
      await store.deleteConnection('ana', 'mail', 'other')
      expect(await store.getConnection('ana', 'mail')).toEqual(connection('ana'))

      await store.replaceSealed('ana', 'mail', 'one', 'two')
      expect(await store.holdConnection('ana', 'mail', 101, 200)).toMatchObject({ sealed: 'two' })
      await store.deleteConnection('ana', 'mail', 'two')
      await store.replaceSealed('ana', 'mail', 'two', 'three')
      expect(await store.getConnection('ana', 'mail')).toBeUndefined()
    })
  })
}

describeStore('in-memory connection store', createInMemoryConnectionStore)

describe('on SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loopzero-connect-'))
  const newPath = () => join(directory, `${crypto.randomUUID()}.db`)
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  describeStore('sqlite connection store', () => createSqliteConnectionStore({ path: newPath() }))

  it('has what another process saved in the same file', async () => {
    const path = newPath()
    const first = createSqliteConnectionStore({ path })
    const second = createSqliteConnectionStore({ path })
    await first.saveConnection(connection('ana'))

    expect(await second.getConnection('ana', 'mail')).toEqual(connection('ana'))
  })
})

const url = process.env.POSTGRES_URL
describe.skipIf(url === undefined)('on PostgreSQL', () => {
  const pool = new pg.Pool({ connectionString: url })
  const prefixes: string[] = []
  afterAll(async () => {
    for (const prefix of prefixes) {
      await pool.query(`DROP TABLE IF EXISTS ${prefix}_connections, ${prefix}_connection_attempts`)
    }
    await pool.end()
  })

  describeStore('postgres connection store', () => {
    const tablePrefix = `t${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
    prefixes.push(tablePrefix)
    return createPostgresConnectionStore({ pool, tablePrefix })
  })
})
