import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli.js'
import { cleanScratch, harness } from '../support/cli-harness.js'
import { runControlTurn } from './support/control-turn.js'
import {
  killInstance,
  startInstance,
  type StartedInstance,
  waitForListener,
  waitForStartLine,
} from './support/instance-process.js'
import { PROFILE_NEEDS_KEY, requireLiveModelKey, skipKeyCheck } from './support/live-model.js'

/**
 * OC-95 and OC-96 against a started instance and a real model: `loopclaw health` answers 0 while
 * the instance runs and 1 once it stopped; `loopclaw logs --follow` prints what the instance logs
 * while a real-model turn runs, with the model key masked; `loopclaw doctor` passes on the same
 * settings. Needs the built entry (`pnpm build`). Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL
 * and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const KEY_SKIP = skipKeyCheck('ops.live.test.ts', PROFILE_NEEDS_KEY)
const PROFILE = 'ops'
const roots: string[] = []
const instances: StartedInstance[] = []
afterEach(cleanScratch)
afterAll(async () => {
  for (const instance of instances.splice(0)) await killInstance(instance.child)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const temp = (name: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `loopclaw-live-ops-${name}-`))
  roots.push(dir)
  return dir
}

async function until(condition: () => boolean, what: string, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe.skipIf(!LIVE || KEY_SKIP)('operating a running instance', () => {
  it(
    'health, doctor and a followed log track an instance through a real-model turn and its stop',
    { timeout: 300_000 },
    async () => {
      const { apiKey: key, keyVariable: keyName } = requireLiveModelKey(PROFILE_NEEDS_KEY)
      const log = join(temp('log'), 'loopclaw.log')
      // The start refuses an instance with no owner; nobody messages this one but the check.
      const modelEnv = {
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL!,
        [keyName]: key,
        LOOPCLAW_LOG_FILE: log,
        LOOPCLAW_OWNERS: 'telegram:1',
      }
      const home = temp('home')
      const instance = await startInstance({
        profile: PROFILE,
        home,
        cwd: temp('cwd'),
        env: modelEnv,
      })
      instances.push(instance)
      await waitForStartLine(instance, PROFILE)
      await waitForListener(instance.child, instance.port, PROFILE)

      // The operator's shell of this instance: its profile and home, so the doctor reads the settings
      // the start read. Without the profile the doctor rightly refused a pairing policy with no state
      // directory, a configuration this instance never ran (live-model run 48960872077).
      const cli = (): ReturnType<typeof harness> => {
        const h = harness()
        Object.assign(h.io, { homeDir: home })
        Object.assign(h.io.env, modelEnv, {
          LOOPCLAW_PROFILE: PROFILE,
          LOOPCLAW_PORT: String(instance.port),
          LOOPCLAW_CONTROL_TOKEN: instance.token,
        })
        return h
      }

      const healthy = cli()
      expect(await runCli(['health'], healthy.io)).toBe(0)
      expect(healthy.stdout()).toBe(`ok: http://127.0.0.1:${instance.port}/health\n`)

      const doctor = cli()
      const doctorCode = await runCli(['doctor'], doctor.io)
      expect(doctorCode, doctor.stdout()).toBe(0)
      expect(doctor.stdout()).not.toContain(key)

      // The follow starts on a log that already holds the start line, and must print what comes after it.
      const follower = cli()
      const stop = new AbortController()
      Object.assign(follower.io, { followSignal: stop.signal })
      const following = runCli(['logs', '--follow', '--lines', '1'], follower.io)
      const before = readFileSync(log, 'utf8')
      const turn = await runControlTurn(
        instance.port,
        instance.token,
        'Reply with the single word: pong',
        120_000,
      )
      expect(turn.status, turn.error).toBe('finished')
      await until(
        () => readFileSync(log, 'utf8').length > before.length,
        'the instance to log the turn',
        30_000,
      )
      const logged = readFileSync(log, 'utf8').slice(before.length).trim().split('\n').at(-1)!
      await until(
        () => follower.stdout().includes(logged),
        `the follow to print "${logged}"`,
        15_000,
      )
      stop.abort()
      expect(await following).toBe(0)
      expect(follower.stdout()).not.toContain(key)

      await killInstance(instance.child)
      const stopped = cli()
      expect(await runCli(['health'], stopped.io)).toBe(1)
      expect(stopped.stdout()).toContain(`not reachable: http://127.0.0.1:${instance.port}/health`)
    },
  )
})
