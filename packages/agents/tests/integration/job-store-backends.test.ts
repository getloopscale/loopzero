// OC-131: one contract for every `JobStore` backend: the file store and the PostgreSQL store run
// the same cases, so a host can switch backends without a scheduled job behaving differently.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  copyJobs,
  createPostgresJobStore,
  JobCopyError,
  PostgresSchemaDriftError,
  PostgresSchemaTooNewError,
} from '../../src/postgres-entry.js'
import {
  createJobStore,
  type JobStore,
  type ScheduledJob,
  ScheduleStoreError,
} from '../../src/schedule/job-store.js'

import { openTestDatabase, POSTGRES_URL, type TestDatabase } from './postgres-test-database.js'

function job(id: string, extra: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id,
    cron: '@daily',
    prompt: `prompt ${id}`,
    target: { platform: 'slack', channelId: 'C1' },
    createdAt: 1,
    ...extra,
  }
}

/** One place a store keeps its jobs; `open` twice is a restart on the same data. */
interface JobStoreLocation {
  open(): Promise<JobStore>
}

interface JobStoreBackend {
  readonly name: string
  readonly skip: boolean
  setUp(): Promise<void>
  tearDown(): Promise<void>
  location(): JobStoreLocation
}

let directory = ''
const fileBackend: JobStoreBackend = {
  name: 'file',
  skip: false,
  async setUp() {
    directory = await mkdtemp(join(tmpdir(), 'job-store-contract-'))
  },
  async tearDown() {
    await rm(directory, { recursive: true, force: true })
  },
  location() {
    const file = join(directory, `${String(Math.random()).slice(2)}.json`)
    return { open: () => Promise.resolve(createJobStore(file)) }
  },
}

let database: TestDatabase | undefined
const postgresBackend: JobStoreBackend = {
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
    const table = db.table('jobs')
    return { open: () => createPostgresJobStore(db.pool, { table }) }
  },
}

for (const backend of [fileBackend, postgresBackend]) {
  describe.skipIf(backend.skip)(`JobStore contract on the ${backend.name} backend`, () => {
    beforeEach(() => backend.setUp())
    afterEach(() => backend.tearDown())

    it('a put job is listed, read by id, and still there after a restart', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a', { timezone: 'America/Sao_Paulo', agent: 'helper' }))
      expect(store.get('a')).toEqual(job('a', { timezone: 'America/Sao_Paulo', agent: 'helper' }))
      expect((await at.open()).list()).toEqual([
        job('a', { timezone: 'America/Sao_Paulo', agent: 'helper' }),
      ])
    })

    it('a put with a held id replaces the job', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a'))
      await store.put(job('a', { prompt: 'changed' }))
      expect((await at.open()).list()).toEqual([job('a', { prompt: 'changed' })])
    })

    it('a paused job stays paused across a restart, and an unpaused put clears it', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a', { paused: true }))
      expect((await at.open()).get('a')?.paused).toBe(true)
      await store.put(job('a'))
      expect((await at.open()).get('a')?.paused).toBeUndefined()
    })

    it('remove resolves true for a held job, false for an absent one, and the removal survives a restart', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a'))
      expect(await store.remove('a')).toBe(true)
      expect(await store.remove('a')).toBe(false)
      expect((await at.open()).list()).toEqual([])
    })

    it('setPreviousOutput keeps the answer for the next run and refuses a job that is gone', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a'))
      expect(await store.setPreviousOutput('a', 'last answer')).toBe(true)
      expect(await store.setPreviousOutput('missing', 'x')).toBe(false)
      expect((await at.open()).get('a')?.previousOutput).toBe('last answer')
      expect((await at.open()).get('missing')).toBeUndefined()
    })

    it('setNextRunAt keeps a self-paced job next run across a restart', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('a', { cron: '@every 5m', pacing: { minMs: 60_000, maxMs: 3_600_000 } }))
      expect(await store.setNextRunAt?.('a', 1_700_000_000_000)).toBe(true)
      expect(await store.setNextRunAt?.('missing', 1)).toBe(false)
      expect((await at.open()).get('a')?.nextRunAt).toBe(1_700_000_000_000)
    })

    it('concurrent puts all land', async () => {
      const at = backend.location()
      const store = await at.open()
      await Promise.all(Array.from({ length: 20 }, (_, i) => store.put(job(`j${String(i)}`))))
      expect((await at.open()).list()).toHaveLength(20)
    })

    it('putMany writes nothing when its guard throws', async () => {
      const at = backend.location()
      const store = await at.open()
      await store.put(job('held'))
      await expect(
        store.putMany?.([job('a'), job('b')], (held) => {
          throw new Error(`refused with ${String(held)} held`)
        }),
      ).rejects.toThrow('refused with 1 held')
      expect((await at.open()).list().map((j) => j.id)).toEqual(['held'])
    })

    it('copyJobs refuses a non-empty target without force and copies over it with force', async () => {
      const source = await backend.location().open()
      await source.put(job('a'))
      await source.put(job('b'))
      const at = backend.location()
      const target = await at.open()
      await target.put(job('x'))
      await expect(copyJobs(source, target, { force: false })).rejects.toBeInstanceOf(JobCopyError)
      expect(await copyJobs(source, target, { force: true })).toBe(2)
      const ids = (await at.open())
        .list()
        .map((j) => j.id)
        .sort((l, r) => l.localeCompare(r))
      expect(ids).toEqual(['a', 'b', 'x'])
    })
  })
}

describe.skipIf(POSTGRES_URL === undefined)('PostgreSQL job store migrations', () => {
  beforeEach(() => postgresBackend.setUp())
  afterEach(() => postgresBackend.tearDown())

  it('records version 1 in the table ledger once, however many times the store opens', async () => {
    const db = database!
    const table = db.table('jobs')
    await createPostgresJobStore(db.pool, { table })
    await createPostgresJobStore(db.pool, { table })
    const { rows } = await db.pool.query<{ version: number; name: string }>(
      `SELECT version, name FROM "${table}_migrations"`,
    )
    expect(rows).toEqual([{ version: 1, name: 'schedule_jobs' }])
  })

  it('adopts a table created before the ledger existed, keeping its jobs', async () => {
    const db = database!
    const table = db.table('jobs')
    await db.pool.query(`CREATE TABLE "${table}" (id text PRIMARY KEY, job jsonb NOT NULL)`)
    await db.pool.query(`INSERT INTO "${table}" (id, job) VALUES ($1, $2::jsonb)`, [
      'old',
      JSON.stringify(job('old')),
    ])
    const store = await createPostgresJobStore(db.pool, { table })
    expect(store.list()).toEqual([job('old')])
  })

  it('several processes opening a fresh table at once apply the migration exactly once', async () => {
    const db = database!
    const table = db.table('jobs')
    await Promise.all(Array.from({ length: 5 }, () => createPostgresJobStore(db.pool, { table })))
    const { rows } = await db.pool.query(`SELECT version FROM "${table}_migrations"`)
    expect(rows).toHaveLength(1)
  })

  it('refuses a table whose ledger is at a newer version than this release', async () => {
    const db = database!
    const table = db.table('jobs')
    await createPostgresJobStore(db.pool, { table })
    await db.pool.query(
      `INSERT INTO "${table}_migrations" (version, name) VALUES (2, 'from_the_future')`,
    )
    await expect(createPostgresJobStore(db.pool, { table })).rejects.toBeInstanceOf(
      PostgresSchemaTooNewError,
    )
  })

  it('refuses a table whose ledger names a migration differently', async () => {
    const db = database!
    const table = db.table('jobs')
    await createPostgresJobStore(db.pool, { table })
    await db.pool.query(`UPDATE "${table}_migrations" SET name = 'edited' WHERE version = 1`)
    await expect(createPostgresJobStore(db.pool, { table })).rejects.toBeInstanceOf(
      PostgresSchemaDriftError,
    )
  })

  it('a database that cannot be reached is a ScheduleStoreError carrying the driver error', async () => {
    const url = new URL(POSTGRES_URL!)
    url.port = '1'
    const { openPostgresPool } = await import('../../src/postgres-entry.js')
    const pool = openPostgresPool(url.toString())
    try {
      const error = await createPostgresJobStore(pool).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(ScheduleStoreError)
      expect((error as Error).cause).toBeInstanceOf(Error)
    } finally {
      await pool.end()
    }
  })
})
