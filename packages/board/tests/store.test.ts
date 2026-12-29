import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { type BoardStore, type Card, createInMemoryBoardStore } from '../src/index.js'
import { createPostgresBoardStore } from '../src/postgres.js'
import { createSqliteBoardStore } from '../src/sqlite.js'

const card = (id: string, fields: Partial<Card> = {}): Card => ({
  id,
  title: id,
  phase: 'triage',
  state: 'waiting',
  attempt: 1,
  revision: 1,
  moves: [],
  results: [],
  createdAt: 1_790_000_000_000,
  updatedAt: 1_790_000_000_000,
  ...fields,
})

function describeStore(name: string, open: () => BoardStore): void {
  describe(name, () => {
    it('returns the cards as they were saved, the oldest first', async () => {
      const store = open()
      await store.insertCard(card('b', { body: 'text' }))
      await store.insertCard(card('a', { phase: 'build' }))

      expect(await store.getCard('b')).toEqual(card('b', { body: 'text' }))
      expect(await store.getCard('c')).toBeUndefined()
      expect((await store.listCards()).map(({ id }) => id)).toEqual(['b', 'a'])
      expect((await store.listCards({ phase: 'build' })).map(({ id }) => id)).toEqual(['a'])
    })

    it('saves one card for a key, and any number without one', async () => {
      const store = open()
      const saved = await Promise.all(
        ['a', 'b', 'c'].map((id) => store.insertCard(card(id, { key: 'issue-7' }))),
      )
      await store.insertCard(card('d'))
      await store.insertCard(card('e'))

      expect(saved.filter(({ created }) => created)).toHaveLength(1)
      expect(new Set(saved.map((one) => one.card.id)).size).toBe(1)
      expect(await store.listCards()).toHaveLength(3)
    })

    it('replaces a card for one of the callers that read it', async () => {
      const store = open()
      const first = card('a')
      await store.insertCard(first)

      const replaced = await Promise.all(
        ['build', 'review'].map((phase) =>
          store.replaceCard(first, card('a', { phase, revision: 2 })),
        ),
      )
      expect(replaced.filter(Boolean)).toHaveLength(1)
      const now = await store.getCard('a')
      expect(now?.revision).toBe(2)
      expect(await store.listCards({ phase: now?.phase })).toHaveLength(1)
      expect(await store.replaceCard(card('x'), card('x'))).toBe(false)
    })
  })
}

describeStore('in-memory board store', createInMemoryBoardStore)

describe('on SQLite', () => {
  const directory = mkdtempSync(join(tmpdir(), 'loopzero-board-'))
  const newPath = () => join(directory, `${crypto.randomUUID()}.db`)
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  describeStore('sqlite board store', () => createSqliteBoardStore({ path: newPath() }))

  it('has what another process saved in the same file', async () => {
    const path = newPath()
    const first = createSqliteBoardStore({ path })
    const second = createSqliteBoardStore({ path })
    await first.insertCard(card('a'))

    expect(await second.getCard('a')).toEqual(card('a'))
  })
})

const url = process.env.POSTGRES_URL
describe.skipIf(url === undefined)('on PostgreSQL', () => {
  const pool = new pg.Pool({ connectionString: url })
  const prefixes: string[] = []
  afterAll(async () => {
    for (const prefix of prefixes) await pool.query(`DROP TABLE IF EXISTS ${prefix}_board_cards`)
    await pool.end()
  })

  describeStore('postgres board store', () => {
    const tablePrefix = `t${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
    prefixes.push(tablePrefix)
    return createPostgresBoardStore({ pool, tablePrefix })
  })
})
