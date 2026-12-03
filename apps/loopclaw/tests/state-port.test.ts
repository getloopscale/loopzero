import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ScheduledJob } from 'loopzero-agents/tools'
import { createPostgresJobStore } from 'loopzero-agents/postgres'
import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { Generations } from '../src/sessions/generations.js'
import { sessionsFile } from '../src/sessions/chat-sessions.js'
import { notEnforced, runControlTurn, startForTools, stop, tempCwd } from './tool-start-fixtures.js'
import { fakeScheduleDatabase } from './support/fake-schedule-database.js'
import { loadScheduleStore, scheduleFile } from '../src/scheduler/scheduler-wiring.js'
import { cleanScratch, harness } from './support/cli-harness.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanScratch()
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const DSN = 'postgres://claw:s3cret-pw@db.example:5432/claw' // trufflehog:ignore -- fake DSN
const SESSIONS = JSON.stringify({ version: 1, generations: { 'telegram:1': 2 } })
const job: ScheduledJob = {
  id: 'j1',
  cron: '@daily',
  prompt: 'say hi',
  target: { platform: 'slack', channelId: 'C1' },
  createdAt: 1,
}

async function instanceWithJob(): Promise<ReturnType<typeof harness>> {
  const h = harness()
  const workspace = tempCwd(cleanups)
  mkdirSync(join(workspace, '.loopclaw'), { recursive: true })
  const sessions = join(workspace, '.loopclaw', 'sessions.json')
  writeFileSync(sessions, SESSIONS)
  await loadScheduleStore(workspace).put(job)
  ;(h.io as { env: NodeJS.ProcessEnv }).env.LOOPCLAW_WORKSPACE = workspace
  return h
}

describe('loopclaw state port', () => {
  it('copies the jobs, keeps the source, and a second run without --force copies nothing', async () => {
    const h = await instanceWithJob()
    const db = fakeScheduleDatabase()
    const io = { ...h.io, database: { openPool: () => db.pool } }
    const workspace = h.io.env.LOOPCLAW_WORKSPACE!
    const before = readFileSync(scheduleFile(workspace), 'utf8')

    expect(await runCli(['state', 'port', '--to', DSN], io)).toBe(0)
    expect(h.stdout()).toContain('copied 1 rows of schedules')
    expect(h.stdout()).not.toContain('s3cret-pw')
    expect(readFileSync(scheduleFile(workspace), 'utf8')).toBe(before)
    expect(readFileSync(join(workspace, '.loopclaw', 'sessions.json'), 'utf8')).toBe(SESSIONS)

    expect((await createPostgresJobStore(db.pool, { table: 'loopclaw_schedules' })).list()).toEqual([job])

    expect(await runCli(['state', 'port', '--to', DSN], io)).toBe(1)
    expect(h.stderr()).toContain('--force')
    expect(h.stderr()).not.toContain('s3cret-pw')
    expect(db.rows.size).toBe(1)
    expect(db.writes).toBe(1)

    expect(await runCli(['state', 'port', '--to', DSN, '--force'], io)).toBe(0)
    expect(db.writes).toBe(2)
    expect(db.rows.size).toBe(1)
    expect(h.stdout().match(/copied 1 rows of schedules/g)).toHaveLength(2)
  })

  it('an instance started on the target lists the same job and keeps the same session', async () => {
    const h = await instanceWithJob()
    const db = fakeScheduleDatabase()
    const workspace = h.io.env.LOOPCLAW_WORKSPACE!
    expect(await runCli(['state', 'port', '--to', DSN], { ...h.io, database: { openPool: () => db.pool } })).toBe(0)

    const started = await startForTools({ LOOPCLAW_DATABASE: DSN }, workspace, { detect: notEnforced }, {
      database: { openPool: () => db.pool },
    })
    try {
      expect(started.error).toBeUndefined()
      const list = (await runControlTurn(started)).tools.find((t) => t.name === 'list_scheduled_jobs')!
      expect(String(await list.handler({}))).toContain(job.id)
      expect(Generations.load(sessionsFile(workspace)).current('telegram:1')).toBe(2)
    } finally {
      await stop(started)
    }
  })

  it('refuses a target that is not a postgres URL', async () => {
    const h = await instanceWithJob()
    expect(await runCli(['state', 'port', '--to', 'sqlite'], h.io)).toBe(1)
    expect(h.stderr()).toContain('postgres')
  })
})
