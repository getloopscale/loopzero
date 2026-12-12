import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { includedConfigurationFiles, loadConfiguration } from '../src/config-file.js'
import { watchConfiguration } from '../src/ops/hot-reload.js'
import { cleanScratch, harness } from './support/cli-harness.js'

/**
 * OC-93: a configuration file that reads other files through `include "<path>"` lines. doctor and
 * status name every included file, the security audit checks their modes, and the hot reload
 * follows an edit to an included file. Offline; `tests/live/ops-config.live.test.ts` runs the same
 * layout against a real model.
 */

afterEach(cleanScratch)

const KEY = 'sk-test-0123456789abcdef'

function split(mainText: string, parts: Readonly<Record<string, string>>) {
  const h = harness()
  const dir = h.io.homeDir
  mkdirSync(join(dir, 'conf.d'), { recursive: true })
  for (const [name, text] of Object.entries(parts)) writeFileSync(join(dir, 'conf.d', name), text, { mode: 0o600 })
  const path = join(dir, 'loopclaw.env')
  writeFileSync(path, mainText, { mode: 0o600 })
  h.io.env.LOOPCLAW_CONFIG = path
  return { h, dir, path }
}

describe('a configuration split over included files', () => {
  it('loads the model from an included file and lists the included files', () => {
    const { dir, path } = split('include "conf.d/model.env"\nLOOPCLAW_PORT="0"\n', {
      'model.env': `LOOPCLAW_MODEL="m-included"\nLOOPZERO_API_KEY="${KEY}"\ninclude "thinking.env"\n`,
      'thinking.env': 'LOOPCLAW_THINKING="low"\n',
    })
    const env: NodeJS.ProcessEnv = { LOOPCLAW_CONFIG: path }
    expect(loadConfiguration(env, dir)).toBe(path)
    expect(env.LOOPCLAW_MODEL).toBe('m-included')
    expect(env.LOOPCLAW_THINKING).toBe('low')
    expect(includedConfigurationFiles(path)).toEqual([join(dir, 'conf.d', 'model.env'), join(dir, 'conf.d', 'thinking.env')])
  })

  it('doctor lists each included file and passes', async () => {
    const { h, dir } = split('include "conf.d/model.env"\nLOOPCLAW_PORT="0"\n', {
      'model.env': `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    // What the start needs besides the model, so the doctor's own reading of the start passes.
    mkdirSync(join(dir, 'workspace'))
    mkdirSync(join(dir, 'state-dir'))
    Object.assign(h.io.env, {
      LOOPCLAW_OWNERS: 'telegram:1',
      LOOPCLAW_STATE_DIR: join(dir, 'state-dir'),
      LOOPCLAW_WORKSPACE: join(dir, 'workspace'),
    })
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(0)
    expect(h.stdout()).toContain(`✓ include: ${join(dir, 'conf.d', 'model.env')}`)
    expect(h.stdout()).not.toContain(KEY)
  })

  // A profile's workspace is made by the start (`claimInstance`), so a fresh profile has none yet. The
  // doctor read it as missing and failed a configuration the start accepts (live-model run
  // 48960872077, ops-config.live.test.ts).
  it('doctor passes a fresh profile whose workspace the start has not made yet', async () => {
    const { h, dir } = split('include "conf.d/model.env"\nLOOPCLAW_PORT="0"\nLOOPCLAW_OWNERS="telegram:1"\n', {
      'model.env': `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    h.io.env.LOOPCLAW_PROFILE = 'fresh'
    const workspace = join(dir, '.loopzero', 'profiles', 'fresh', 'workspace')

    expect(await runCli(['doctor', '--offline'], h.io), h.stdout()).toBe(0)
    expect(h.stdout()).toContain('✓ settings:')
    expect(existsSync(workspace), 'the doctor does not create it').toBe(false)
  })

  it('doctor still fails an explicit workspace that does not exist', async () => {
    const { h, dir } = split('include "conf.d/model.env"\nLOOPCLAW_PORT="0"\nLOOPCLAW_OWNERS="telegram:1"\n', {
      'model.env': `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    Object.assign(h.io.env, { LOOPCLAW_DM_POLICY: 'allowlist', LOOPCLAW_WORKSPACE: join(dir, 'no-such-workspace') })

    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('✗ settings: LOOPCLAW_WORKSPACE must be an existing directory')
  })

  it('doctor fails on a missing included file, naming the file and line of the include', async () => {
    const { h, path } = split(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\ninclude "conf.d/absent.env"\n`, {})
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain(`✗ config: ${path}: ${path}:3: include "conf.d/absent.env" names a file that does not exist`)
    expect(h.stdout()).not.toContain(KEY)
  })

  it('doctor fails on an include cycle', async () => {
    const { h } = split('include "conf.d/a.env"\n', {
      'a.env': 'include "b.env"\n',
      'b.env': 'include "a.env"\n',
    })
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('forms a cycle')
  })

  it('status prints the included files after the configuration file', async () => {
    const { h, dir, path } = split('include "conf.d/model.env"\ninclude "conf.d/channels.env"\n', {
      'model.env': `LOOPCLAW_MODEL="m-status"\nLOOPZERO_API_KEY="${KEY}"\n`,
      'channels.env': 'LOOPCLAW_PORT="0"\n',
    })
    h.useRunner(() => Promise.resolve({ code: 3, stdout: '', stderr: '' }))
    await runCli(['status'], h.io)
    expect(h.stdout()).toContain(
      `config: ${path}\nincludes: ${join(dir, 'conf.d', 'model.env')}, ${join(dir, 'conf.d', 'channels.env')}\n`,
    )
    expect(h.stdout()).toContain('model: m-status\n')
    expect(h.stdout()).not.toContain(KEY)
  })

  it('status prints no includes line for a file without include lines', async () => {
    const { h } = split(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`, {})
    h.useRunner(() => Promise.resolve({ code: 3, stdout: '', stderr: '' }))
    await runCli(['status'], h.io)
    expect(h.stdout()).not.toContain('includes:')
  })

  it('the security audit reports an included file readable beyond its owner, and --fix narrows it', async () => {
    const { h, dir } = split('include "conf.d/model.env"\n', {
      'model.env': `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    const part = join(dir, 'conf.d', 'model.env')
    chmodSync(part, 0o644)
    expect(await runCli(['security', 'audit'], h.io)).toBe(3)
    expect(h.stdout()).toContain(`SA-001 (fixable with --fix): ${part} is readable beyond its owner`)
    const fixed = harness()
    Object.assign(fixed.io, { homeDir: h.io.homeDir, env: h.io.env })
    expect(await runCli(['security', 'audit', '--fix'], fixed.io)).toBe(0)
    expect(fixed.stdout()).toContain('fixed SA-001')
    expect(statSync(part).mode & 0o777).toBe(0o600)
  })

  it('the hot reload applies a model change written to an included file', async () => {
    const { dir, path } = split('include "conf.d/model.env"\n', {
      'model.env': `LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    const env: Record<string, string | undefined> = { LOOPCLAW_CONFIG: path }
    loadConfiguration(env, dir)
    const lines: string[] = []
    const watcher = watchConfiguration(path, env, { debounceMs: 20, write: (line) => lines.push(line) })
    try {
      writeFileSync(join(dir, 'conf.d', 'model.env'), `LOOPCLAW_MODEL="b"\nLOOPZERO_API_KEY="${KEY}"\n`)
      await until(() => env.LOOPCLAW_MODEL === 'b')
      expect(lines).toEqual(['config: reloaded: applied LOOPCLAW_MODEL'])
    } finally {
      watcher.close()
    }
  })

  it('the hot reload refuses an edit that includes a missing file, naming the file and line', async () => {
    const { dir, path } = split('include "conf.d/model.env"\n', {
      'model.env': `LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`,
    })
    const env: Record<string, string | undefined> = { LOOPCLAW_CONFIG: path }
    loadConfiguration(env, dir)
    const lines: string[] = []
    const watcher = watchConfiguration(path, env, { debounceMs: 20, write: (line) => lines.push(line) })
    try {
      writeFileSync(join(dir, 'conf.d', 'model.env'), `LOOPCLAW_MODEL="b"\nLOOPZERO_API_KEY="${KEY}"\ninclude "gone.env"\n`)
      await until(() => lines.length > 0)
      expect(lines[0]).toBe(
        `config: reload refused: ${join(dir, 'conf.d', 'model.env')}:3: include "gone.env" names a file that does not exist: ${join(dir, 'conf.d', 'gone.env')}`,
      )
      expect(env.LOOPCLAW_MODEL).toBe('a')
    } finally {
      watcher.close()
    }
  })
})

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the configuration watcher')
    // The poll interval of a condition wait with a deadline.
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
