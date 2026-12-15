import { afterAll, describe, it } from 'vitest'

import { createPostgresFeedbackStore } from '../../src/server/agent/feedback-store-postgres.js'
import { setFeedbackStore } from '../../src/server/agent/feedback-store.js'
import type { PoolLike } from '../../src/server/storage/storage-types.js'
import {
  letsOnlyTheAuthorChangeIt,
  listsTheLatestFirst,
  returnsWhatWasPosted,
  showsOthersOnlyToWhoMayReadAll,
} from './feedback-cases.js'

const POSTGRES_URL = process.env.POSTGRES_URL

const pgModule = (await import(/* @vite-ignore */ 'pg' as string).catch(() => undefined)) as
  | { default?: { Pool: new (o: object) => PoolLike & { end(): Promise<void> } } }
  | undefined

describe.skipIf(!POSTGRES_URL)('feedback in PostgreSQL', () => {
  const Pool = pgModule?.default?.Pool
  if (!Pool) throw new Error('POSTGRES_URL is set but `pg` does not resolve')
  const pool = new Pool({ connectionString: POSTGRES_URL, max: 4 })
  afterAll(async () => {
    setFeedbackStore(undefined)
    await pool.end()
  })

  it('returns what was posted for a trace', () =>
    returnsWhatWasPosted(createPostgresFeedbackStore({ pool })))
  it('lets only the author change it', () =>
    letsOnlyTheAuthorChangeIt(createPostgresFeedbackStore({ pool })))
  it('shows what others wrote only to who may read all', () =>
    showsOthersOnlyToWhoMayReadAll(createPostgresFeedbackStore({ pool })))
  it('lists the latest first', () => listsTheLatestFirst(createPostgresFeedbackStore({ pool })))
})
