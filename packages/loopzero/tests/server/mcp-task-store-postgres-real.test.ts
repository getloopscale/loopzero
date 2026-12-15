import { afterAll, describe, it } from 'vitest'

import { createPostgresMcpTaskStore } from '../../src/server/agent/mcp-task-store-postgres.js'
import { setMcpTaskStore } from '../../src/server/agent/mcp-task-store.js'
import type { PoolLike } from '../../src/server/storage/storage-types.js'
import {
  anExpiredTaskIsUnknown,
  aTaskNobodyRunsFails,
  cancelStopsTheTool,
  completesOnALaterPoll,
  waitsForTheClientsAnswer,
} from './mcp-task-cases.js'

const POSTGRES_URL = process.env.POSTGRES_URL

const pgModule = (await import(/* @vite-ignore */ 'pg' as string).catch(() => undefined)) as
  | { default?: { Pool: new (o: object) => PoolLike & { end(): Promise<void> } } }
  | undefined

describe.skipIf(!POSTGRES_URL)('MCP tasks in PostgreSQL', () => {
  const Pool = pgModule?.default?.Pool
  if (!Pool) throw new Error('POSTGRES_URL is set but `pg` does not resolve')
  const pool = new Pool({ connectionString: POSTGRES_URL, max: 4 })
  afterAll(async () => {
    setMcpTaskStore(undefined)
    await pool.end()
  })

  it('completes a long call on a later poll', () =>
    completesOnALaterPoll(createPostgresMcpTaskStore({ pool })))
  it('waits for the client to answer', () =>
    waitsForTheClientsAnswer(createPostgresMcpTaskStore({ pool })))
  it('stops the tool of a cancelled task', () =>
    cancelStopsTheTool(createPostgresMcpTaskStore({ pool })))
  it('fails a task whose instance stopped', () =>
    aTaskNobodyRunsFails(createPostgresMcpTaskStore({ pool })))
  it('forgets an expired task', () => anExpiredTaskIsUnknown(createPostgresMcpTaskStore({ pool })))
})
