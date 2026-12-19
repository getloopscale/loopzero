import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import { runControlTurn } from './support/control-turn.js'
import { killInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { PROFILE_NEEDS_KEY, requireLiveModelKey, skipKeyCheck } from './support/live-model.js'

/**
 * OC-93 end to end, through the `loopclaw` command an operator runs (the built `dist/cli.js`) and a
 * real model: a configuration file named by `LOOPCLAW_CONFIG` (LoopClaw's counterpart of
 * `OPENCLAW_CONFIG_PATH`) reads the model and its key from a second file through an
 * `include "<path>"` line (the counterpart of OpenClaw's `$include`). It passes `loopclaw doctor`,
 * which names the included file, and a copy with one setting the start refuses fails it by name;
 * `loopclaw start` serves a real-model turn; `loopclaw status` reports that foreground instance as
 * running and names the included file; a model change written to the included file applies to the
 * next turn with no restart; `loopclaw logs` shows the turns. Needs the built entry (`pnpm build`).
 * Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key, on Linux (teardown finds the instance
 * through /proc).
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.platform === 'linux'
const KEY_SKIP = skipKeyCheck('ops-config.live.test.ts', PROFILE_NEEDS_KEY)
const CLI = join(fileURLToPath(new URL('../..', import.meta.url)), 'dist', 'cli.js')
const PROFILE = 'ops-config'
const TURN_MS = 120_000
// A model id no provider serves: a turn on it fails, which shows the reloaded value is the one in use.
const MISSING_MODEL = 'openrouter/loopclaw-live/no-such-model-for-reload'

let root: string | undefined
let started: ChildProcess | undefined

/** Every process whose environment names `config`: the `loopclaw start` process and the instance it runs. */
function processesWith(config: string): number[] {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((name) => {
      try {
        return readFileSync(`/proc/${name}/environ`, 'utf8').split('\0').includes(`LOOPCLAW_CONFIG=${config}`)
      } catch {
        return false
      }
    })
    .map(Number)
}

afterAll(async () => {
  if (started !== undefined) await killInstance(started)
  if (root !== undefined) {
    for (const pid of processesWith(join(root, 'loopclaw.env'))) process.kill(pid, 'SIGKILL')
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

interface CliRun {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

async function until(condition: () => boolean, what: string, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    // The poll interval of a condition wait with a deadline.
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe.skipIf(!LIVE || KEY_SKIP)('the configuration of a running instance through the loopclaw command', () => {
  it(
    'doctor, status, a real-model turn, a hot-reloaded model and the logs, all on one configuration file',
    { timeout: TURN_MS * 4 },
    async () => {
      const { model, apiKey: key, keyVariable: keyName } = requireLiveModelKey(PROFILE_NEEDS_KEY)
      root = mkdtempSync(join(tmpdir(), 'loopclaw-live-ops-config-'))
      const home = join(root, 'home')
      mkdirSync(home)
      const config = join(root, 'loopclaw.env')
      const log = join(root, 'logs', 'loopclaw.log')
      const port = await freePort()
      const token = randomBytes(24).toString('base64url')
      // The model and its key live in an included file, the rest in the file LOOPCLAW_CONFIG names.
      mkdirSync(join(root, 'conf.d'))
      const modelFile = join(root, 'conf.d', 'model.env')
      const modelSettings = (modelId: string): string => [`LOOPCLAW_MODEL="${modelId}"`, `${keyName}="${key}"`, ''].join('\n')
      writeFileSync(modelFile, modelSettings(model), { mode: 0o600 })
      const settings = (): string =>
        [
          'include "conf.d/model.env"',
          `LOOPCLAW_PORT="${port}"`,
          `LOOPCLAW_CONTROL_TOKEN="${token}"`,
          // The start refuses an instance with no owner; nobody messages this one but the check.
          'LOOPCLAW_OWNERS="telegram:owner"',
          `LOOPCLAW_LOG_FILE="${log}"`,
          '',
        ].join('\n')
      writeFileSync(config, settings(), { mode: 0o600 })
      // What an operator's shell holds: the path to the file and a profile, never a setting.
      const env = (file: string): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, HOME: home, LOOPCLAW_CONFIG: file, LOOPCLAW_PROFILE: PROFILE })
      const loopclaw = (args: readonly string[], file = config): Promise<CliRun> => runLoopclaw(args, env(file))

      // (1) doctor: healthy on the file, and a copy with one setting the start refuses fails it by name.
      const healthy = await loopclaw(['doctor'])
      expect(healthy.code, healthy.stdout).toBe(0)
      expect(healthy.stdout).toContain(`✓ config: ${config}`)
      expect(healthy.stdout).toContain(`✓ include: ${modelFile}`)
      expect(healthy.stdout).toContain('✓ settings: the start accepts the listener, owner and workspace settings')
      expect(healthy.stdout).not.toContain(key)
      const broken = join(root, 'broken.env')
      writeFileSync(broken, `${settings()}LOOPCLAW_THINKING="loud"\n`, { mode: 0o600 })
      const refused = await loopclaw(['doctor'], broken)
      expect(refused.code, refused.stdout).toBe(3)
      expect(refused.stdout).toContain('✗ settings: LOOPCLAW_THINKING must be one of')
      expect(refused.stdout).not.toContain(key)

      // The instance, started the way the operator starts it.
      let output = ''
      started = spawn(process.execPath, [CLI, 'start'], { env: env(config), stdio: ['ignore', 'pipe', 'pipe'] })
      started.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
      started.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
      await waitForStartLine({ child: started, port, token, output: () => output }, PROFILE)
      await waitForListener(started, port, PROFILE)

      // (2) status shows the running instance, its file and its model.
      const status = await loopclaw(['status'])
      expect(status.code, status.stdout).toBe(0)
      expect(status.stdout).toContain(`instance: loopclaw-${PROFILE}\n`)
      expect(status.stdout).toContain(`config: ${config}\nincludes: ${modelFile}\n`)
      expect(status.stdout).toContain(`model: ${model}\n`)
      expect(status.stdout).toContain(`running: http://127.0.0.1:${port}/health answers\n`)
      expect(status.stdout).not.toContain(key)

      // (3) a real-model turn answers.
      const first = await runControlTurn(port, token, 'Reply with the single word: pong', TURN_MS)
      expect(first.status, `${first.error}\n${output}`).toBe('finished')
      expect(first.text.toLowerCase()).toContain('pong')

      // (4) a model change in the included file applies to the next turn, then the change back, with no restart.
      const reloads = (): number => output.split('config: reloaded: applied LOOPCLAW_MODEL').length - 1
      writeFileSync(modelFile, modelSettings(MISSING_MODEL), { mode: 0o600 })
      await until(() => reloads() === 1, 'the reload of the missing model', 15_000)
      const onMissing = await runControlTurn(port, token, 'Reply with the single word: pong', TURN_MS)
      expect(onMissing.status, output).toBe('failed')
      expect(onMissing.error).toContain('no-such-model-for-reload')
      writeFileSync(modelFile, modelSettings(model), { mode: 0o600 })
      await until(() => reloads() === 2, 'the reload of the working model', 15_000)
      const restored = await runControlTurn(port, token, 'Reply with the single word: pong', TURN_MS)
      expect(restored.status, `${restored.error}\n${output}`).toBe('finished')
      expect(restored.text.toLowerCase()).toContain('pong')
      expect(started.exitCode).toBeNull()
      expect(output.split(`loopclaw-${PROFILE}: instance started`).length - 1, output).toBe(1)
      expect(output).not.toContain('restarting')

      // (5) the logs show the turns: the usage line of each answered one and the failure on the missing model.
      const logs = await loopclaw(['logs', '--lines', '200'])
      expect(logs.code, logs.stderr).toBe(0)
      expect(logs.stdout.split(`usage control ${model} `).length - 1, logs.stdout).toBe(2)
      expect(logs.stdout).toContain('config: reloaded: applied LOOPCLAW_MODEL')
      expect(logs.stdout).toMatch(/turn failed: .*no-such-model-for-reload/)
      expect(logs.stdout).not.toContain(key)
      expect(logs.stdout).not.toContain(token)
    },
  )
})

/** Runs `loopclaw <args>` from the built entry and collects its exit code and output. */
function runLoopclaw(args: readonly string[], env: NodeJS.ProcessEnv): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** A port nothing listens on now, read from a socket bound to 0 and closed. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (address === null || typeof address === 'string') throw new Error('no port from a socket bound to 0')
  return address.port
}
