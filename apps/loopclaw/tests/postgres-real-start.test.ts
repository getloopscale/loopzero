// OC-131: `LOOPCLAW_DATABASE` against a real PostgreSQL, through `startLoopClaw`: the scheduled jobs
// and the exec approval receipts land in the framework's PostgreSQL stores. Runs when `POSTGRES_URL`
// names a server this suite may create and drop the `loopclaw_*` tables in; skipped otherwise.
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { openPostgresPool } from 'loopzero-agents/postgres'
import type { AgentOptions, Plugin } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { startLoopClaw } from '../src/composition.js'
import type { GeneralPlugin } from '../src/tools/general-plugin.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'
import { capturingStream, fakeBuilders, TELEGRAM_AND_LINE } from './composition-fixtures.js'
import { assistant, FakeAgent, finished, messageEvent, waitFor } from './fakes.js'
import { harness } from './support/cli-harness.js'
import { handlerOf } from './support/plugin-host.js'
import { enforced, runControlTurn, startForTools, stop, tempCwd } from './tool-start-fixtures.js'
import type { ToolStart } from './tool-start-fixtures.js'

const POSTGRES_URL = process.env.POSTGRES_URL
const TABLES = ['loopclaw_schedules', 'loopclaw_approval_receipts']

const cleanups: (() => void)[] = []
const started: ToolStart[] = []

async function dropTables(): Promise<void> {
  const pool = openPostgresPool(POSTGRES_URL!)
  try {
    for (const table of TABLES) await pool.query(`DROP TABLE IF EXISTS "${table}", "${table}_migrations"`)
  } finally {
    await pool.end()
  }
}

async function receiptRows(): Promise<{ run_id: string; tool: string; allowed: boolean }[]> {
  const pool = openPostgresPool(POSTGRES_URL!)
  try {
    return (await pool.query<{ run_id: string; tool: string; allowed: boolean }>('SELECT run_id, tool, allowed FROM "loopclaw_approval_receipts" ORDER BY seq')).rows
  } finally {
    await pool.end()
  }
}

describe.skipIf(POSTGRES_URL === undefined)('startLoopClaw on a real PostgreSQL', () => {
  beforeEach(() => dropTables())
  afterEach(async () => {
    for (const start of started.splice(0)) await stop(start)
    for (const cleanup of cleanups.splice(0)) cleanup()
    await dropTables()
  })

  it('an exec decision of a /control turn is a receipt row in PostgreSQL that loopclaw audit reads back', async () => {
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const state = makeHostToolsWorkspace()
    cleanups.push(() => state.remove())
    const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_STATE_DIR: state.path, LOOPCLAW_DATABASE: POSTGRES_URL }
    const start = await startForTools(env, workspace.path, { detect: enforced }, {
      execApproval: { ask: () => Promise.resolve({ answer: 'once', by: 'telegram:42' }) },
    })
    started.push(start)
    expect(start.error).toBeUndefined()

    const gate = ((await runControlTurn(start)).plugins ?? []).find((plugin) => plugin.name === 'loopclaw-exec-approval')
    const hook = handlerOf(gate as GeneralPlugin) as (context: unknown) => Promise<unknown>
    expect(await hook({ name: 'shell_exec', args: { command: 'make test' }, agentId: 'control', runId: 'run-postgres-1' })).toBeUndefined()

    expect(await receiptRows()).toEqual([{ run_id: 'run-postgres-1', tool: 'shell_exec', allowed: true }])
    expect(existsSync(join(state.path, 'activity.jsonl'))).toBe(false)
    const h = harness()
    const code = await runCli(['audit', '--run', 'run-postgres-1'], { ...h.io, env: { ...h.io.env, ...env } })
    expect(code).toBe(0)
    expect(h.stdout()).toMatch(/run=run-postgres-1 shell_exec approved by person:telegram:42 .*"make test"/)
  })

  it('an exec decision in a chat session is a receipt row in PostgreSQL', async () => {
    const state = makeHostToolsWorkspace()
    cleanups.push(() => state.remove())
    const workspace = tempCwd(cleanups)
    const { adapters, builders } = fakeBuilders()
    const opened: { id: string; options: AgentOptions }[] = []
    const app = await startLoopClaw({
      env: { ...TELEGRAM_AND_LINE, LOOPCLAW_OWNERS: 'telegram:chat-owner-pg', LOOPCLAW_DM_POLICY: 'open', LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_STATE_DIR: state.path, LOOPCLAW_DATABASE: POSTGRES_URL },
      agentFactory: () => new FakeAgent({ frames: [] }),
      getOrCreate: (id, options) => {
        opened.push({ id, options })
        return Promise.resolve(Object.assign(new FakeAgent({ frames: [assistant('ok'), finished()] }), { dispose: () => Promise.resolve() }))
      },
      builders,
      signals: new EventEmitter(),
      exit: () => undefined,
      streams: [capturingStream()],
    })
    try {
      const telegram = adapters.get('telegram')!
      await telegram.deliver(messageEvent('telegram', 'hello', 'chat-owner-pg'))
      await waitFor(() => opened.length === 1, 2000, 'the chat session agent')
      const plugins = (opened[0]!.options.plugins ?? []) as readonly Plugin[]
      const gate = plugins.find((plugin) => plugin.name === 'loopclaw-exec-approval')
      const hook = handlerOf(gate as GeneralPlugin) as (context: unknown) => Promise<unknown>
      // The chat gate asks the session itself; the owner's /approve answers it.
      const sentBefore = telegram.sent.length
      const run = hook({ name: 'shell_exec', args: { command: 'ls' }, agentId: opened[0]!.id, runId: 'run-chat-postgres-1' })
      await waitFor(() => telegram.sent.length > sentBefore, 2000, 'the question in the chat')
      await telegram.deliver(messageEvent('telegram', '/approve', 'chat-owner-pg'))
      expect(await run).toBeUndefined()
      expect(await receiptRows()).toEqual([{ run_id: 'run-chat-postgres-1', tool: 'shell_exec', allowed: true }])
    } finally {
      await app.loop.stopAll()
      await app.close()
    }
  })

  it('a job a /control turn schedules is a row in PostgreSQL and is listed again after a restart', async () => {
    const cwd = tempCwd(cleanups)
    const env = { LOOPCLAW_DATABASE: POSTGRES_URL }
    const first = await startForTools(env, cwd, { detect: enforced })
    started.push(first)
    expect(first.error).toBeUndefined()
    const schedule = (await runControlTurn(first)).tools.find((tool) => tool.name === 'schedule_job')!
    const answer = JSON.parse(String(await schedule.handler({ cron: '@daily', prompt: 'say hi', platform: 'telegram', channelId: '42' }))) as { ok: boolean; id: string }
    expect(answer.ok).toBe(true)
    await stop(first)
    started.splice(started.indexOf(first), 1)

    const second = await startForTools(env, cwd, { detect: enforced })
    started.push(second)
    const list = (await runControlTurn(second)).tools.find((tool) => tool.name === 'list_scheduled_jobs')!
    expect(String(await list.handler({}))).toContain(answer.id)
  })
})
