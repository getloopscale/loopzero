import { describe, expect, it } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import type { PoolLike } from '../../packages/loopzero/src/server/storage/storage-types.js'
import { createTestJobQueue } from '../../packages/loopzero/src/testing/index.js'

/**
 * How an app tests its own jobs against a real Postgres with `loopzero/testing`: its own pool, an
 * isolated table, `drain()` to run what is queued, and `close()` to leave the database as it was.
 */

const POSTGRES_URL = process.env.POSTGRES_URL

type Pool = PoolLike & { end(): Promise<void> }

async function openPool(): Promise<Pool> {
  const pg = (await import(/* @vite-ignore */ 'pg' as string)) as {
    default: { Pool: new (config: { connectionString?: string }) => Pool }
  }
  return new pg.default.Pool({ connectionString: POSTGRES_URL })
}

describe.skipIf(!POSTGRES_URL)('an app testing its jobs with the Postgres kit', () => {
  it('runs a queued job and the jobs it queues, until nothing is left', async () => {
    const pool = await openPool()
    const sent: string[] = []
    const queued: { enqueue: (text: string) => Promise<unknown> } = {
      enqueue: () => Promise.resolve(),
    }
    const reply = defineJob('reply', {
      async handler({ input }) {
        const { text } = input as { text: string }
        sent.push(text)
        if (text === 'hello') await queued.enqueue('follow-up')
      },
    })
    const jobs = await createTestJobQueue({ pool, jobs: [reply] })
    queued.enqueue = (text) => jobs.backend.enqueue({ name: 'reply', input: { text } })
    try {
      await jobs.backend.enqueue({ name: 'reply', input: { text: 'hello' } })
      expect(await jobs.drain()).toBe(2)
      expect(sent).toEqual(['hello', 'follow-up'])
    } finally {
      await jobs.close()
      await pool.end()
    }
  })

  it('gives each queue its own table and drops it on close', async () => {
    const pool = await openPool()
    const a = await createTestJobQueue({ pool, jobs: [] })
    const b = await createTestJobQueue({ pool, jobs: [] })
    expect(a.tableName).not.toBe(b.tableName)
    await a.close()
    await b.close()
    const left = await pool.query<{ t: string | null }>(`SELECT to_regclass($1) AS t`, [
      a.tableName,
    ])
    expect(left.rows[0].t).toBeNull()
    await pool.end()
  })

  it('leaves a job held by runAt for later instead of waiting for it', async () => {
    const pool = await openPool()
    const remind = defineJob('remind', { handler: () => undefined })
    const jobs = await createTestJobQueue({ pool, jobs: [remind] })
    try {
      await jobs.backend.enqueue({
        name: 'remind',
        input: {},
        runAt: new Date(Date.now() + 60_000),
      })
      expect(await jobs.drain()).toBe(0)
    } finally {
      await jobs.close()
      await pool.end()
    }
  })
})
