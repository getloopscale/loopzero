import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PlatformName } from '@getloopscale/loopzero-gateway'
import { createJobStore } from '@getloopscale/loopzero-agents/tools'
import { Cron } from '@getloopscale/loopzero-sdk'
import { fn, Workflow } from '@getloopscale/loopzero-sdk/workflow'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { TurnAgent, TurnRun } from '../src/agent-port.js'
import type { StartedPlatform } from '../src/channels/channel-loop.js'
import { LoopBotConfigError } from '../src/control-plane/errors.js'
import { HEARTBEAT_FILE, heartbeatJob, readHeartbeatSettings } from '../src/scheduler/heartbeat.js'
import { type RunningScheduler, scheduleFile, wireScheduler } from '../src/scheduler/scheduler-wiring.js'
import { resolveToolSettings } from '../src/tools/tool-settings.js'
import { FakeAdapter } from './fakes.js'
import { notEnforced, startForTools, stop, tempCwd } from './tool-start-fixtures.js'

/** An agent that records each prompt and answers `beat`. */
class RecordingAgent implements TurnAgent {
  readonly prompts: string[] = []

  send(text: string): Promise<TurnRun> {
    this.prompts.push(text)
    return Promise.resolve({
      // eslint-disable-next-line @typescript-eslint/require-await -- the port's stream is async
      async *stream() {
        yield { type: 'assistant' }
      },
      cancel: () => Promise.resolve(),
      wait: () => Promise.resolve({ status: 'finished', result: 'beat' }),
    })
  }
}

/** A workflow that does nothing, to ask the SDK whether it accepts a cron. */
const probe = () => Workflow.create({ name: 'probe' }).then(fn('noop', () => 'ok')).commit()

let dir: string
let running: RunningScheduler | undefined
const cleanups: (() => void)[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heartbeat-'))
})

afterEach(async () => {
  await running?.stop()
  running = undefined
  rmSync(dir, { recursive: true, force: true })
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function startWithHeartbeat(agent: RecordingAgent, telegram: FakeAdapter): Promise<RunningScheduler> {
  const settings = readHeartbeatSettings({ LOOPBOT_HEARTBEAT: '*/30 * * * * telegram:-100200' })
  if (settings === undefined) throw new Error('the heartbeat was not read')
  const started = new Map<PlatformName, StartedPlatform>([['telegram', { adapter: telegram } as unknown as StartedPlatform]])
  running = wireScheduler({
    store: createJobStore(scheduleFile(dir)),
    loop: { started },
    buildRunAgent: () => agent,
    tools: resolveToolSettings({}, dir, { detect: notEnforced, warn: () => undefined }),
    platforms: ['telegram'],
    heartbeat: heartbeatJob(dir, settings),
    write: () => undefined,
  })
  await running.start()
  return running
}

describe('the heartbeat', () => {
  it('runs the heartbeat on the prompt in HEARTBEAT.md', async () => {
    writeFileSync(join(dir, HEARTBEAT_FILE), 'Check the build and report.\n')
    const agent = new RecordingAgent()
    const telegram = new FakeAdapter('telegram')
    const { scheduler } = await startWithHeartbeat(agent, telegram)
    expect(await scheduler.fire('heartbeat')).toBe('delivered')
    expect(agent.prompts[0]).toContain('Task:\nCheck the build and report.')
    expect(telegram.sent).toEqual([{ channel: { id: '-100200', type: 'group' }, text: 'beat' }])
    // Read on each fire: an edit reaches the next run without a restart.
    writeFileSync(join(dir, HEARTBEAT_FILE), 'Now check the queue.')
    await scheduler.fire('heartbeat')
    expect(agent.prompts[1]).toContain('Task:\nNow check the queue.')
    expect(agent.prompts[1]).toContain('Previous output:\nbeat')
  })

  it('calls no model when HEARTBEAT.md is blank', async () => {
    const agent = new RecordingAgent()
    const telegram = new FakeAdapter('telegram')
    const { scheduler } = await startWithHeartbeat(agent, telegram)
    expect(await scheduler.fire('heartbeat')).toBe('empty')
    writeFileSync(join(dir, HEARTBEAT_FILE), '  \n\n')
    expect(await scheduler.fire('heartbeat')).toBe('empty')
    expect(agent.prompts).toEqual([])
    expect(telegram.sent).toEqual([])
  })

  it('is off when LOOPBOT_HEARTBEAT is unset or blank', () => {
    expect(readHeartbeatSettings({})).toBeUndefined()
    expect(readHeartbeatSettings({ LOOPBOT_HEARTBEAT: '  ' })).toBeUndefined()
  })

  it('reads a shorthand cron and its target', () => {
    expect(readHeartbeatSettings({ LOOPBOT_HEARTBEAT: '@hourly slack:C123' })).toEqual({
      cron: '@hourly',
      target: { platform: 'slack', channelId: 'C123' },
    })
  })

  it('refuses LOOPBOT_HEARTBEAT with no target naming the variable', () => {
    const refusal = () => readHeartbeatSettings({ LOOPBOT_HEARTBEAT: '*/30 * * * *' })
    expect(refusal).toThrow(LoopBotConfigError)
    expect(refusal).toThrow(expect.objectContaining({ variable: 'LOOPBOT_HEARTBEAT' }))
    expect(refusal).toThrow('LOOPBOT_HEARTBEAT')
  })

  it('refuses a heartbeat platform outside the ten', () => {
    const refusal = () => readHeartbeatSettings({ LOOPBOT_HEARTBEAT: '@daily myspace:42' })
    expect(refusal).toThrow(LoopBotConfigError)
    expect(refusal).toThrow(/LOOPBOT_HEARTBEAT.*myspace/)
  })

  it('refuses a heartbeat cron the SDK rejects', async () => {
    for (const cron of ['99 * * * *', '*/0 * * * *', '@fortnightly', '* * * *', '5-1 * * * *']) {
      const refusal = () => readHeartbeatSettings({ LOOPBOT_HEARTBEAT: `${cron} telegram:42` })
      expect(refusal, cron).toThrow(LoopBotConfigError)
      expect(refusal, cron).toThrow('LOOPBOT_HEARTBEAT')
      await expect(Cron.create({ cron, enabled: false, workflow: probe() }), cron).rejects.toThrow(/cron/i)
    }
  })

  it('accepts every cron the SDK accepts', async () => {
    for (const cron of ['*/15 * * * *', '0 9 * * 1-5', '0,30 8-18 * * *', '0 0 1 1 *', '@weekly']) {
      expect(readHeartbeatSettings({ LOOPBOT_HEARTBEAT: `${cron} telegram:42` })?.cron, cron).toBe(cron)
      const created = await Cron.create({ cron, enabled: false, workflow: probe() })
      await Cron.delete(created.id)
    }
  })

  it('refuses the start on a malformed LOOPBOT_HEARTBEAT before any channel connects', async () => {
    const workspace = tempCwd(cleanups)
    const app = await startForTools(
      { LOOPBOT_WORKSPACE: workspace, LOOPBOT_HEARTBEAT: 'every minute' },
      workspace,
      { detect: notEnforced },
    )
    await stop(app)
    expect(app.error).toBeInstanceOf(LoopBotConfigError)
    expect(app.builds()).toBe(0)
  })

  it('announces the heartbeat in the start line', async () => {
    const workspace = tempCwd(cleanups)
    const app = await startForTools(
      { LOOPBOT_WORKSPACE: workspace, LOOPBOT_HEARTBEAT: '@daily telegram:42' },
      workspace,
      { detect: notEnforced },
    )
    try {
      expect(app.error).toBeUndefined()
      expect(app.output()).toContain('scheduler: 0 jobs, heartbeat on')
    } finally {
      await stop(app)
    }
  })
})
