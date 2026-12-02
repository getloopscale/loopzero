import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { definitionPath } from '../src/daemon.js'
import type { Runner } from '../src/run-command.js'
import { cleanScratch, harness, scratchDir } from './support/cli-harness.js'

afterEach(cleanScratch)

/**
 * `loopclaw onboard --install-daemon` (OC-133): the headless setup the Jetson and Boat guides use,
 * onboarding and the login service in one command. The service manager is the recording runner;
 * the live run against a real systemd is `tests/live/daemon.live.test.ts`.
 */
const KEY_VARIABLE = 'ONBOARD_DAEMON_TEST_KEY'

function onboardArgs(workspace: string, extra: readonly string[] = []): string[] {
  return [
    'onboard',
    '--yes',
    '--model',
    'openrouter/google/gemini-2.5-flash-lite',
    '--api-key-env',
    KEY_VARIABLE,
    '--port',
    '8787',
    '--owners',
    'telegram:1',
    '--workspace',
    workspace,
    ...extra,
  ]
}

function setup(answer: (command: string, args: readonly string[]) => number = () => 0) {
  const dir = scratchDir()
  const entry = join(dir, 'main.js')
  writeFileSync(entry, '')
  const h = harness(entry)
  // A token-shaped literal is assembled at run time so secret scanners do not flag the fixture.
  h.io.env[KEY_VARIABLE] = ['sk', 'onboard', 'daemon', 'test'].join('-')
  const calls: string[] = []
  const runner: Runner = (command, args) => {
    calls.push([command, ...args].join(' '))
    return Promise.resolve({ code: answer(command, args), stdout: '', stderr: '' })
  }
  h.useRunner(runner)
  return { h, calls, workspace: join(dir, 'work'), unit: definitionPath('linux', 'loopclaw', h.io.homeDir) }
}

describe('loopclaw onboard --install-daemon', () => {
  it('writes the configuration, then installs and starts the login service', async () => {
    const { h, calls, workspace, unit } = setup()

    const code = await runCli(onboardArgs(workspace, ['--install-daemon']), h.io)

    expect(code, h.stderr()).toBe(0)
    expect(existsSync(join(h.io.homeDir, 'config', 'loopclaw', 'loopclaw.env'))).toBe(true)
    expect(existsSync(unit)).toBe(true)
    expect(calls).toContain('systemctl --user enable --now -- loopclaw.service')
  })

  it('without the flag, onboarding touches no service manager', async () => {
    const { h, calls, workspace, unit } = setup()

    expect(await runCli(onboardArgs(workspace), h.io)).toBe(0)

    expect(calls).toEqual([])
    expect(existsSync(unit)).toBe(false)
  })

  it('a refused onboarding installs no service', async () => {
    const { h, calls, workspace, unit } = setup()

    const code = await runCli(onboardArgs(workspace, ['--install-daemon', '--port', 'not-a-port']), h.io)

    expect(code).toBe(1)
    expect(calls).toEqual([])
    expect(existsSync(unit)).toBe(false)
  })

  it('a service manager refusal exits 1, names the cause and keeps the configuration', async () => {
    const { h, workspace, unit } = setup((command, args) => (command === 'systemctl' && args.includes('enable') ? 1 : 0))

    const code = await runCli(onboardArgs(workspace, ['--install-daemon']), h.io)

    expect(code).toBe(1)
    expect(h.stderr()).toContain('loopclaw daemon: ')
    expect(h.stderr()).toContain('systemctl --user enable --now -- loopclaw.service')
    expect(existsSync(join(h.io.homeDir, 'config', 'loopclaw', 'loopclaw.env'))).toBe(true)
    expect(existsSync(unit)).toBe(false)
  })
})
