import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli.js'
import { harness } from '../support/cli-harness.js'
import { killInstance, type StartedInstance, startInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { skipKeyCheck } from './support/live-model.js'

/**
 * The synthetic channel and `loopclaw qa run` against a real model (OC-161): a LoopClaw process
 * started from source with `LOOPCLAW_SYNTHETIC_CHANNEL=on` and no chat platform, driven over
 * `/synthetic` by the CLI with a two-scenario file. The admin RPC (OC-160) is on in the same
 * process and reports the synthetic platform.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and OPENROUTER_API_KEY.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const KEY_SKIP = skipKeyCheck('qa-lab.live.test.ts', 'a profiled instance keeps its own LOOPZERO_AUTH_HOME, and this check hands it OPENROUTER_API_KEY', process.env, ['OPENROUTER_API_KEY'])
const APP = fileURLToPath(new URL('../..', import.meta.url))
const SCENARIOS = join(APP, 'tests', 'live', 'fixtures', 'qa-smoke.qa.json')
const TSX_LOADER = import.meta.resolve('tsx')

describe.skipIf(!LIVE || KEY_SKIP)('the synthetic channel and QA Lab, live', () => {
  const children: StartedInstance[] = []
  const scratch: string[] = []

  afterEach(async () => {
    for (const instance of children.splice(0)) await killInstance(instance.child)
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('runs a scenario file through loopclaw qa run on a real model and reports every scenario passed', { timeout: 300_000 }, async () => {
    if (!process.env.LOOPCLAW_MODEL || !process.env.OPENROUTER_API_KEY) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and OPENROUTER_API_KEY')
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-qa-live-'))
    scratch.push(root)
    const instance = await startInstance({
      profile: 'qa',
      home: root,
      cwd: root,
      argv: ['--import', TSX_LOADER, join(APP, 'src', 'main.ts')],
      env: {
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        // The profile gives the instance its own state and workspace under this home.
        XDG_CONFIG_HOME: join(root, 'config'),
        // A synthetic sender cannot be an owner; open direct messages let it reach the agent.
        LOOPCLAW_OWNERS: 'telegram:1',
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
        LOOPCLAW_QA_SCENARIOS: SCENARIOS,
        LOOPCLAW_ADMIN_RPC: 'on',
      },
    })
    children.push(instance)
    try {
      await waitForStartLine(instance, 'qa', 120_000)
      await waitForListener(instance.child, instance.port, 'qa', 60_000)
    } catch (error) {
      // What the instance wrote is the only record of why it did not start.
      throw new Error(`${(error as Error).message}\n${instance.output()}`, { cause: error })
    }

    const cli = harness()
    Object.assign(cli.io.env, { LOOPCLAW_CONTROL_TOKEN: instance.token, LOOPCLAW_PORT: String(instance.port) })
    const code = await runCli(['qa', 'run', SCENARIOS, '--json'], cli.io)
    const report = JSON.parse(cli.stdout()) as { ok: boolean; passed: number; scenarios: { id: string; ok: boolean; steps: { error?: string; matched?: { text?: string } }[] }[] }

    expect(report.scenarios.map((scenario) => [scenario.id, scenario.ok]), cli.stdout()).toEqual([
      ['answers-in-a-direct-chat', true],
      ['keeps-the-conversation', true],
    ])
    expect(code).toBe(0)
    expect(cli.stdout()).not.toContain(process.env.OPENROUTER_API_KEY)
    expect(instance.output()).toContain('loopclaw: synthetic channel on')

    const status = await fetch(`http://127.0.0.1:${instance.port}/api/v1/admin/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${instance.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'channels.status', params: { channel: 'synthetic' } }),
    })
    expect(await status.json()).toMatchObject({ ok: true, payload: { channels: [{ platform: 'synthetic', state: 'started' }] } })
  })
})
