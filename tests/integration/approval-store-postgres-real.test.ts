/**
 * Pending approvals in Postgres (#38): they outlive the process that wrote them, one caller takes
 * each, and an expired one is settled by a sweep with nobody calling the approve route.
 *
 * Runs against a real Postgres when `POSTGRES_URL` is set, on a table of its own.
 */
import { randomUUID } from 'node:crypto'

import pg from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import type { StoredApproval } from '../../packages/loopzero/src/server/agent/approval-types.js'
import {
  settleApproval,
  settleExpiredApprovals,
  type ToolDecision,
} from '../../packages/loopzero/src/server/agent/approval-settle.js'
import { createPostgresApprovalStore } from '../../packages/loopzero/src/server/agent/approval-store-postgres.js'

const url = process.env.POSTGRES_URL

function pending(overrides: Partial<StoredApproval> = {}): StoredApproval {
  return {
    schemaVersion: 1,
    approvalId: `ap-${randomUUID()}`,
    agentName: 'chat',
    sessionId: 's-1',
    toolUseId: 'tu-1',
    toolName: 'start_task',
    question: 'Start the task?',
    expiresAt: Date.now() + 60_000,
    onTimeout: 'abort',
    ...overrides,
  }
}

describe.skipIf(!url)('createPostgresApprovalStore', () => {
  const table = `loopzero_approvals_test_${randomUUID().slice(0, 8)}`
  const pools: pg.Pool[] = []
  const open = () => {
    const pool = new pg.Pool({ connectionString: url })
    pools.push(pool)
    return createPostgresApprovalStore({ pool, tableName: table })
  }

  beforeAll(async () => {
    await open().migrate()
  })
  afterEach(async () => {
    await pools[0].query(`DELETE FROM ${table}`)
  })
  afterAll(async () => {
    await pools[0].query(`DROP TABLE IF EXISTS ${table}`)
    await Promise.all(pools.map((p) => p.end()))
  })

  it('keeps a pending approval for a process started after the one that wrote it', async () => {
    const record = pending()
    await open().put(record)

    const restarted = open()

    expect(await restarted.get(record.approvalId)).toEqual(record)
    expect((await restarted.list()).map((r) => r.approvalId)).toEqual([record.approvalId])
  })

  it('migrates twice without harm', async () => {
    const store = open()
    await store.put(pending())
    await store.migrate()
    expect(await store.list()).toHaveLength(1)
  })

  it('gives an approval to one of two callers claiming it at once', async () => {
    const record = pending()
    await open().put(record)

    const [a, b] = await Promise.all([
      open().claim(record.approvalId),
      open().claim(record.approvalId),
    ])

    expect([a, b].filter((r) => r !== undefined)).toEqual([record])
    expect(await open().get(record.approvalId)).toBeUndefined()
  })

  it('claims only the expired approvals, each once across two sweeping processes', async () => {
    const expired = [
      pending({ expiresAt: Date.now() - 1000 }),
      pending({ expiresAt: Date.now() - 1 }),
    ]
    const live = pending()
    for (const r of [...expired, live]) await open().put(r)

    const [a, b] = await Promise.all([
      open().claimExpired(Date.now()),
      open().claimExpired(Date.now()),
    ])

    const claimed = [...a, ...b].map((r) => r.approvalId).sort((x, y) => x.localeCompare(y))
    expect(claimed).toEqual(expired.map((r) => r.approvalId).sort((x, y) => x.localeCompare(y)))
    expect((await open().list()).map((r) => r.approvalId)).toEqual([live.approvalId])
  })

  it('refuses a table name that is not a plain identifier', () => {
    const pool = new pg.Pool({ connectionString: url })
    pools.push(pool)
    expect(() => createPostgresApprovalStore({ pool, tableName: 'x; DROP TABLE y' })).toThrow(
      /table name/,
    )
  })

  describe('settled by code, after a restart', () => {
    it('resumes the session with the decision a chat button gave', async () => {
      const record = pending()
      await open().put(record)
      const resumed: ToolDecision[] = []

      const outcome = await settleApproval(
        open(),
        record.approvalId,
        { approved: true },
        (r, d) => {
          resumed.push(d)
          return Promise.resolve(r.sessionId)
        },
      )

      expect(outcome).toMatchObject({ status: 'settled', result: 's-1' })
      expect(resumed).toEqual([{ toolUseId: 'tu-1', behavior: 'allow' }])
      expect(await open().get(record.approvalId)).toBeUndefined()
    })

    it('answers not_pending to the second tap', async () => {
      const record = pending()
      await open().put(record)
      const resume = () => Promise.resolve('ok')
      await settleApproval(open(), record.approvalId, { approved: true }, resume)

      const again = await settleApproval(open(), record.approvalId, { approved: true }, resume)

      expect(again).toEqual({ status: 'not_pending' })
    })
  })

  describe('the expiry sweep', () => {
    it('settles an expired approval by its onTimeout, with nobody calling the route', async () => {
      const aborted = pending({ expiresAt: Date.now() - 1, onTimeout: 'abort' })
      const proceeded = pending({
        expiresAt: Date.now() - 1,
        onTimeout: 'proceed',
        sessionId: 's-2',
      })
      const live = pending({ sessionId: 's-3' })
      for (const r of [aborted, proceeded, live]) await open().put(r)
      const resumed: [string, ToolDecision][] = []

      const settled = await settleExpiredApprovals(open(), (r, d) => {
        resumed.push([r.sessionId, d])
        return Promise.resolve()
      })

      expect(settled).toBe(2)
      resumed.sort((x, y) => x[0].localeCompare(y[0]))
      expect(resumed).toEqual([
        ['s-1', { toolUseId: 'tu-1', behavior: 'deny', message: expect.stringContaining('abort') }],
        [
          's-2',
          { toolUseId: 'tu-1', behavior: 'allow', message: expect.stringContaining('proceed') },
        ],
      ])
      expect((await open().list()).map((r) => r.approvalId)).toEqual([live.approvalId])
    })

    it('keeps an expired approval for the next sweep when its resume fails', async () => {
      const record = pending({ expiresAt: Date.now() - 1 })
      await open().put(record)

      await expect(
        settleExpiredApprovals(open(), () => Promise.reject(new Error('the agent is down'))),
      ).rejects.toThrow(/the agent is down/)

      expect(await open().get(record.approvalId)).toEqual(record)
    })
  })
})
