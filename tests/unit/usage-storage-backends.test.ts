/**
 * OC-131: one contract for every durable `UsageStorageAdapter`: `SqliteUsageStorage` and the
 * PostgreSQL storage from `loopzero-agents/postgres` run the same cases, so swapping the adapter
 * never changes an invoice.
 *
 * The SQLite leg needs `node:sqlite` (absent at the engine floor, see `usage-storage-sqlite.test.ts`);
 * the PostgreSQL leg needs `POSTGRES_URL`. A leg whose backend is missing is skipped, never faked.
 */
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createPostgresUsageStorage,
  openPostgresPool,
  type PostgresPool,
  type PostgresUsageStorage,
} from '../../packages/agents/src/postgres-entry.js'
import type { UsageStorageAdapter } from '../../packages/loopzero/src/server/cost/cost-types.js'
import { SqliteUsageStorage } from '../../packages/loopzero/src/server/cost/sqlite/index.js'

const POSTGRES_URL = process.env.POSTGRES_URL

const HAS_SQLITE = (() => {
  try {
    createRequire(import.meta.url)('node:sqlite')
    return true
  } catch {
    return false
  }
})()

/** One place usage is kept; `open` twice is a restart on the same data. */
interface UsageBackend {
  readonly name: string
  readonly skip: boolean
  setUp(): Promise<void>
  tearDown(): Promise<void>
  open(): Promise<UsageStorageAdapter>
}

let directory = ''
const opened: SqliteUsageStorage[] = []
const sqliteBackend: UsageBackend = {
  name: 'sqlite',
  skip: !HAS_SQLITE,
  setUp() {
    directory = mkdtempSync(join(tmpdir(), 'usage-contract-'))
    return Promise.resolve()
  },
  async tearDown() {
    for (const storage of opened.splice(0)) await storage.dispose()
    rmSync(directory, { recursive: true, force: true })
  },
  open() {
    const storage = new SqliteUsageStorage(join(directory, 'usage.db'))
    opened.push(storage)
    return Promise.resolve(storage)
  },
}

let pool: PostgresPool & { end(): Promise<void> }
let table = ''
const postgresBackend: UsageBackend = {
  name: 'postgres',
  skip: POSTGRES_URL === undefined,
  async setUp() {
    pool = openPostgresPool(POSTGRES_URL!)
    table = `usage_${randomBytes(4).toString('hex')}`
  },
  async tearDown() {
    await pool.query(`DROP TABLE IF EXISTS "${table}", "${table}_migrations"`)
    await pool.end()
  },
  open: () => Promise.resolve(createPostgresUsageStorage(pool, { table })),
}

const day = (d: number): Date => new Date(Date.UTC(2026, 0, d, 12))
const january = {
  from: new Date(Date.UTC(2026, 0, 1)),
  to: new Date(Date.UTC(2026, 0, 31, 23, 59, 59, 999)),
}

for (const backend of [sqliteBackend, postgresBackend]) {
  describe.skipIf(backend.skip)(
    `UsageStorageAdapter contract on the ${backend.name} backend`,
    () => {
      beforeEach(() => backend.setUp())
      afterEach(() => backend.tearDown())

      it('sums tokens, cost and runs for a user in a period', async () => {
        const usage = await backend.open()
        await usage.record({
          kind: 'llm',
          userId: 'u1',
          model: 'm',
          tokens: { input: 100, output: 50 },
          costUsd: 0.25,
          timestamp: day(3),
        })
        await usage.record({
          kind: 'llm',
          userId: 'u1',
          model: 'm',
          tokens: { input: 10, output: 5 },
          costUsd: 0.5,
          timestamp: day(4),
        })
        expect(await usage.getUsage({ userId: 'u1', period: january })).toMatchObject({
          totalTokens: 165,
          totalCostUsd: 0.75,
          runs: 2,
        })
      })

      it('answers the same totals after a restart', async () => {
        await (
          await backend.open()
        ).record({
          kind: 'llm',
          userId: 'u1',
          model: 'm',
          tokens: { input: 7, output: 3 },
          costUsd: 0.125,
          timestamp: day(5),
        })
        expect(
          await (await backend.open()).getUsage({ userId: 'u1', period: january }),
        ).toMatchObject({ totalTokens: 10, totalCostUsd: 0.125, runs: 1 })
      })

      it('keeps users apart', async () => {
        const usage = await backend.open()
        await usage.record({
          kind: 'llm',
          userId: 'u1',
          model: 'm',
          tokens: { input: 1, output: 1 },
          costUsd: 1,
          timestamp: day(6),
        })
        await usage.record({
          kind: 'llm',
          userId: 'u2',
          model: 'm',
          tokens: { input: 5, output: 5 },
          costUsd: 2,
          timestamp: day(6),
        })
        expect(await usage.getUsage({ userId: 'u2', period: january })).toMatchObject({
          totalTokens: 10,
          totalCostUsd: 2,
          runs: 1,
        })
      })

      it('includes both ends of the period and nothing outside it', async () => {
        const usage = await backend.open()
        for (const timestamp of [
          new Date(january.from.getTime() - 1),
          january.from,
          january.to,
          new Date(january.to.getTime() + 1),
        ]) {
          await usage.record({
            kind: 'llm',
            userId: 'u1',
            model: 'm',
            tokens: { input: 1, output: 0 },
            costUsd: 1,
            timestamp,
          })
        }
        expect(await usage.getUsage({ userId: 'u1', period: january })).toMatchObject({
          totalTokens: 2,
          totalCostUsd: 2,
          runs: 2,
        })
      })

      it('stores a tool call without counting it in the token totals', async () => {
        const usage = await backend.open()
        await usage.record({
          kind: 'tool',
          userId: 'u1',
          conversationId: 'c',
          toolName: 'web_fetch',
          callId: 'call-1',
          success: false,
          durationMs: 12,
          errorMessage: 'timeout',
          timestamp: day(7),
        })
        expect(await usage.getUsage({ userId: 'u1', period: january })).toMatchObject({
          totalTokens: 0,
          totalCostUsd: 0,
          runs: 0,
        })
      })

      it('reads a record with no kind as an LLM call', async () => {
        const usage = await backend.open()
        await usage.record({
          userId: 'u1',
          model: 'm',
          tokens: { input: 2, output: 2 },
          costUsd: 0.5,
          timestamp: day(8),
        })
        expect(await usage.getUsage({ userId: 'u1', period: january })).toMatchObject({
          totalTokens: 4,
          totalCostUsd: 0.5,
          runs: 1,
        })
      })

      it('answers zeros for a user with no records', async () => {
        const usage = await backend.open()
        expect(await usage.getUsage({ userId: 'nobody', period: january })).toMatchObject({
          totalTokens: 0,
          totalCostUsd: 0,
          runs: 0,
        })
      })
    },
  )
}

describe.skipIf(POSTGRES_URL === undefined)(
  'PostgreSQL usage storage beyond the SQLite contract',
  () => {
    beforeEach(() => postgresBackend.setUp())
    afterEach(() => postgresBackend.tearDown())

    async function twoModels(): Promise<PostgresUsageStorage> {
      const usage = createPostgresUsageStorage(pool, { table })
      await usage.record({
        kind: 'llm',
        model: 'a',
        tokens: { input: 1, output: 1, cacheRead: 4 },
        costUsd: 1,
        timestamp: day(9),
      })
      await usage.record({
        kind: 'llm',
        userId: 'u1',
        model: 'b',
        tokens: { input: 2, output: 2 },
        costUsd: 0.5,
        priced: false,
        timestamp: day(9),
      })
      return usage
    }

    it('matches every user and every time when the query names neither', async () => {
      const usage = await twoModels()
      expect(await usage.getUsage({})).toMatchObject({ totalTokens: 6, runs: 2 })
    })

    it('narrows the totals to one model', async () => {
      const usage = createPostgresUsageStorage(pool, { table })
      await usage.record({
        kind: 'llm',
        model: 'a',
        tokens: { input: 1, output: 1 },
        costUsd: 1,
        timestamp: day(9),
      })
      await usage.record({
        kind: 'llm',
        model: 'b',
        tokens: { input: 2, output: 2 },
        costUsd: 2,
        timestamp: day(9),
      })
      expect(await usage.getUsage({ model: 'b' })).toEqual({
        totalTokens: 4,
        totalCostUsd: 2,
        runs: 1,
        unpricedRuns: 0,
      })
    })

    it('counts an unpriced run without adding its cost', async () => {
      const usage = await twoModels()
      expect(await usage.getUsage({})).toEqual({
        totalTokens: 6,
        totalCostUsd: 1,
        runs: 2,
        unpricedRuns: 1,
      })
    })

    it('keeps its own migration ledger', async () => {
      await createPostgresUsageStorage(pool, { table }).ready()
      const { rows } = await pool.query(`SELECT version, name FROM "${table}_migrations"`)
      expect(rows).toEqual([{ version: 1, name: 'usage_records' }])
    })
  },
)
