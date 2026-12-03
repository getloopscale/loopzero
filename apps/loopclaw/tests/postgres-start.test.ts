import { existsSync } from 'node:fs'

import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import type { DatabasePool } from '../src/database-setting.js'
import { scheduleFile } from '../src/scheduler/scheduler-wiring.js'
import { notEnforced, runControlTurn, startForTools, stop, tempCwd } from './tool-start-fixtures.js'
import type { ToolStart } from './tool-start-fixtures.js'
import { fakeScheduleDatabase } from './support/fake-schedule-database.js'

const DSN = 'postgres://claw:s3cret-pw@db.example:5432/claw' // trufflehog:ignore -- fake DSN, db.example never resolves
const cleanups: (() => void)[] = []
const started: ToolStart[] = []
afterEach(async () => {
  for (const s of started.splice(0)) await stop(s)
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function start(
  env: Record<string, string>,
  cwd: string,
  extra: Parameters<typeof startForTools>[3],
): Promise<ToolStart> {
  const result = await startForTools(env, cwd, { detect: notEnforced }, extra)
  started.push(result)
  return result
}

describe('startLoopClaw with LOOPCLAW_DATABASE', () => {
  it('a job a turn creates is a Postgres row and is listed again after a restart', async () => {
    const db = fakeScheduleDatabase()
    const cwd = tempCwd(cleanups)
    const env = { LOOPCLAW_DATABASE: DSN }

    const first = await start(env, cwd, {
      database: { openPool: () => db.pool },
    })
    expect(first.error).toBeUndefined()
    const tools = (await runControlTurn(first)).tools
    const schedule = tools.find((tool) => tool.name === 'schedule_job')!
    const answer = JSON.parse(
      String(
        await schedule.handler({
          cron: '@daily',
          prompt: 'say hi',
          platform: 'telegram',
          channelId: '42',
        }),
      ),
    ) as { ok: boolean; id: string }
    expect(answer.ok).toBe(true)
    expect(db.rows.size).toBe(1)
    expect(existsSync(scheduleFile(cwd))).toBe(false)
    await stop(first)
    started.splice(started.indexOf(first), 1)

    const second = await start(env, cwd, {
      database: { openPool: () => db.pool },
    })
    expect(second.error).toBeUndefined()
    const list = (await runControlTurn(second)).tools.find(
      (tool) => tool.name === 'list_scheduled_jobs',
    )!
    expect(String(await list.handler({}))).toContain(answer.id)
  })

  it('refuses the start, without falling back to the file, when the database is down', async () => {
    const cwd = tempCwd(cleanups)
    const refused = (): Promise<never> => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    const down: DatabasePool = { query: refused, connect: refused, end: () => Promise.resolve() }
    const result = await start({ LOOPCLAW_DATABASE: DSN }, cwd, {
      database: { openPool: () => down },
    })
    expect(result.error?.message).toMatch(/PostgreSQL migrate on "loopclaw_approval_receipts" failed: connect ECONNREFUSED/)
    expect(existsSync(scheduleFile(cwd))).toBe(false)
  })

  it('names LOOPCLAW_DATABASE when the value is neither a file engine nor a postgres URL', async () => {
    const result = await start({ LOOPCLAW_DATABASE: 'mysql://x' }, tempCwd(cleanups), {})
    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect((result.error as LoopClawConfigError).variable).toBe('LOOPCLAW_DATABASE')
    expect(result.builds()).toBe(0)
  })
})
