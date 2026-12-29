import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createInMemoryTeamStore, type GateRecord, type TeamStore } from '../src/index.js'
import { createPostgresTeamStore } from '../src/postgres.js'
import { createSqliteTeamStore } from '../src/sqlite.js'

// The record shape is the exported `GateRecord`, the type the runtime writes through.
const record = (id: string, fields: Partial<GateRecord> = {}): GateRecord => ({
  id,
  gate: 'approve-script',
  scope: 's1',
  subject: { kind: 'video', id: 'v1' },
  question: 'Lock this script?',
  requestedAt: 1_790_000_000_000,
  ...fields,
})

const decision = (by: string) =>
  ({ outcome: { decision: 'approve' }, by: `owner:${by}`, decidedAt: 1_790_000_000_500 }) as const

function describeStore(name: string, open: () => TeamStore): void {
  describe(name, () => {
    it('returns the records of a scope as they were saved, the oldest first', async () => {
      const store = open()
      await store.insert(record('b', { context: { script: 'text' }, via: ['slack'] }))
      await store.insert(record('a', { decision: { outcome: 1, by: 'auto', decidedAt: 5 } }))
      await store.insert(record('c', { scope: 's2' }))

      expect(await store.get('b')).toEqual(
        record('b', { context: { script: 'text' }, via: ['slack'] }),
      )
      expect(await store.get('z')).toBeUndefined()
      expect((await store.list('s1')).map(({ id }) => id)).toEqual(['b', 'a'])
      expect((await store.list('s2')).map(({ id }) => id)).toEqual(['c'])
    })

    it('settles a pending record for one caller only', async () => {
      const store = open()
      await store.insert(record('a'))

      const settled = await Promise.all(['ana', 'bia'].map((by) => store.settle('a', decision(by))))

      expect(settled.filter(Boolean)).toHaveLength(1)
      const winner = settled[0] ? 'ana' : 'bia'
      expect((await store.get('a'))?.decision).toEqual(decision(winner))
      expect(await store.settle('a', decision('caio'))).toBe(false)
      expect(await store.settle('missing', decision('caio'))).toBe(false)
    })

    it('inserts a record once and hands every later caller the first one', async () => {
      const store = open()

      const stored = await Promise.all(
        ['first', 'second', 'third'].map((question) =>
          store.insertIfAbsent(record('k1', { question })),
        ),
      )

      const winner = stored[0].question
      expect(stored.map((r) => r.question)).toEqual([winner, winner, winner])
      expect((await store.list('s1')).map(({ id }) => id)).toEqual(['k1'])
      expect((await store.get('k1'))?.question).toBe(winner)
    })
  })
}

describeStore('in-memory team store', createInMemoryTeamStore)

describe('on SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loopzero-team-'))
  const newPath = () => join(directory, `${crypto.randomUUID()}.db`)
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  describeStore('sqlite team store', () => createSqliteTeamStore({ path: newPath() }))

  it('has what another process saved in the same file', async () => {
    const path = newPath()
    const first = createSqliteTeamStore({ path })
    const second = createSqliteTeamStore({ path })
    await first.insert(record('a'))

    expect(await second.get('a')).toEqual(record('a'))
  })
})

const url = process.env.POSTGRES_URL
describe.skipIf(url === undefined)('on PostgreSQL', () => {
  const pool = new pg.Pool({ connectionString: url })
  const prefixes: string[] = []
  afterAll(async () => {
    for (const prefix of prefixes) await pool.query(`DROP TABLE IF EXISTS ${prefix}_team_gates`)
    await pool.end()
  })

  describeStore('postgres team store', () => {
    const tablePrefix = `t${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
    prefixes.push(tablePrefix)
    return createPostgresTeamStore({ pool, tablePrefix })
  })

  it('refuses a table prefix that is not a plain SQL identifier', () => {
    expect(() => createPostgresTeamStore({ pool, tablePrefix: 'x; DROP TABLE y' })).toThrow(
      TypeError,
    )
  })
})
