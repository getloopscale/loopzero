// OC-131: one contract for every `ApprovalLedger` backend (the approval gate's audit log): the JSON
// Lines file and the PostgreSQL table run the same cases.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  type ApprovalLedger,
  type ApprovalRecord,
  createJsonlLedger,
} from '../../src/auth/approval-ledger.js'
import {
  createPostgresApprovalLedger,
  openPostgresPool,
  PostgresStoreError,
} from '../../src/postgres-entry.js'

import { openTestDatabase, POSTGRES_URL, type TestDatabase } from './postgres-test-database.js'

type ReadableLedger = ApprovalLedger & { read(): Promise<ApprovalRecord[]> }

function receipt(runId: string, extra: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    at: '2026-12-02T10:00:00.000Z',
    runId,
    agentId: 'assistant',
    tool: 'exec',
    query: { tool: 'exec', scope: '/work', command: 'ls -la' },
    allowed: true,
    decidedBy: 'saved',
    reason: 'a saved approval covers it',
    ...extra,
  }
}

interface LedgerBackend {
  readonly name: string
  readonly skip: boolean
  setUp(): Promise<void>
  tearDown(): Promise<void>
  /** One ledger location; opening it twice is a restart on the same data. */
  location(): { open(): Promise<ReadableLedger> }
}

let directory = ''
const fileBackend: LedgerBackend = {
  name: 'JSON Lines',
  skip: false,
  async setUp() {
    directory = await mkdtemp(join(tmpdir(), 'ledger-contract-'))
  },
  async tearDown() {
    await rm(directory, { recursive: true, force: true })
  },
  location() {
    const dir = join(directory, String(Math.random()).slice(2))
    return { open: () => Promise.resolve(createJsonlLedger(dir)) }
  },
}

let database: TestDatabase | undefined
const postgresBackend: LedgerBackend = {
  name: 'postgres',
  skip: POSTGRES_URL === undefined,
  setUp() {
    database = openTestDatabase()
    return Promise.resolve()
  },
  async tearDown() {
    await database?.close()
  },
  location() {
    const db = database!
    const table = db.table('receipts')
    return { open: () => Promise.resolve(createPostgresApprovalLedger(db.pool, { table })) }
  },
}

for (const backend of [fileBackend, postgresBackend]) {
  describe.skipIf(backend.skip)(`ApprovalLedger contract on the ${backend.name} backend`, () => {
    beforeEach(() => backend.setUp())
    afterEach(() => backend.tearDown())

    it('an empty ledger reads as no receipts', async () => {
      expect(await (await backend.location().open()).read()).toEqual([])
    })

    it('receipts read back exactly as appended, in append order, after a restart', async () => {
      const at = backend.location()
      const ledger = await at.open()
      const denied = receipt('run-2', { allowed: false, decidedBy: 'person:42', reason: 'not now' })
      const unclassified: ApprovalRecord = { ...receipt('run-3'), decidedBy: 'none' }
      delete (unclassified as { query?: unknown }).query
      await ledger.append(receipt('run-1'))
      await ledger.append(denied)
      await ledger.append(unclassified)
      expect(await (await at.open()).read()).toEqual([receipt('run-1'), denied, unclassified])
    })

    it('concurrent appends all land', async () => {
      const at = backend.location()
      const ledger = await at.open()
      await Promise.all(
        Array.from({ length: 25 }, (_, i) => ledger.append(receipt(`run-${String(i)}`))),
      )
      expect(await (await at.open()).read()).toHaveLength(25)
    })
  })
}

describe.skipIf(POSTGRES_URL === undefined)('PostgreSQL approval ledger', () => {
  beforeEach(() => postgresBackend.setUp())
  afterEach(() => postgresBackend.tearDown())

  it('refuses a damaged receipt on read, naming the table, as the file ledger refuses a damaged line', async () => {
    const db = database!
    const table = db.table('receipts')
    const ledger = createPostgresApprovalLedger(db.pool, { table })
    await ledger.append(receipt('run-1'))
    await db.pool.query(`UPDATE "${table}" SET record = 'not json'`)
    const error = await ledger.read().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PostgresStoreError)
    expect((error as Error).message).toContain(table)
  })

  it('a server that cannot be reached fails ready() with a retryable PostgresStoreError', async () => {
    const url = new URL(POSTGRES_URL!)
    url.port = '1'
    const pool = openPostgresPool(url.toString())
    try {
      const error = await createPostgresApprovalLedger(pool)
        .ready()
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(PostgresStoreError)
      expect((error as PostgresStoreError).isRetryable).toBe(true)
    } finally {
      await pool.end()
    }
  })

  it('keeps its own migration ledger', async () => {
    const db = database!
    const table = db.table('receipts')
    await createPostgresApprovalLedger(db.pool, { table }).ready()
    const { rows } = await db.pool.query(`SELECT version, name FROM "${table}_migrations"`)
    expect(rows).toEqual([{ version: 1, name: 'approval_receipts' }])
  })
})
