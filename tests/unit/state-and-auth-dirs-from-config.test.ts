import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyConfiguredDirectories } from '../../packages/loopzero/src/config/configured-directories.js'
import { loadConfig } from '../../packages/loopzero/src/config/load-config.js'
import { loopZeroConfigSchema } from '../../packages/loopzero/src/config/schema.js'
import { stateRoot, userRoot } from '../../packages/loopzero/src/config/state-root.js'

/**
 * `state.dir` and `auth.dir` in `loopzero.config.ts` say where a project's runtime state and its
 * credential store live. They reach `loopzero-sdk` through the variables it reads
 * (`LOOPZERO_STATE_DIR`, `LOOPZERO_AUTH_HOME`), set before anything resolves a path, and an explicit
 * environment value always wins over the config.
 */
describe('the config schema', () => {
  it('accepts state.dir and auth.dir', () => {
    const config = loopZeroConfigSchema.parse({ state: { dir: '.state' }, auth: { dir: 'creds' } })
    expect(config.state?.dir).toBe('.state')
    expect(config.auth?.dir).toBe('creds')
  })

  it('refuses a blank directory', () => {
    expect(loopZeroConfigSchema.safeParse({ state: { dir: '  ' } }).success).toBe(false)
    expect(loopZeroConfigSchema.safeParse({ auth: { dir: '' } }).success).toBe(false)
  })
})

describe('applyConfiguredDirectories', () => {
  it('sets both variables from the config, resolved against the project root', () => {
    const env: Record<string, string | undefined> = {}
    applyConfiguredDirectories(
      { state: { dir: '.state' }, auth: { dir: '/srv/creds' } },
      '/app',
      env,
    )

    expect(env.LOOPZERO_STATE_DIR).toBe(resolve('/app', '.state'))
    expect(env.LOOPZERO_AUTH_HOME).toBe('/srv/creds')
  })

  it('leaves an explicit environment value alone', () => {
    const env: Record<string, string | undefined> = {
      LOOPZERO_STATE_DIR: '/from/env',
      LOOPZERO_AUTH_HOME: '/auth/from/env',
    }
    applyConfiguredDirectories({ state: { dir: '.state' }, auth: { dir: 'creds' } }, '/app', env)

    expect(env.LOOPZERO_STATE_DIR).toBe('/from/env')
    expect(env.LOOPZERO_AUTH_HOME).toBe('/auth/from/env')
  })

  it('follows the config when it changes and the value is still the one it set', () => {
    const env: Record<string, string | undefined> = {}
    applyConfiguredDirectories({ state: { dir: 'one' } }, '/app', env)
    applyConfiguredDirectories({ state: { dir: 'two' } }, '/app', env)

    expect(env.LOOPZERO_STATE_DIR).toBe(resolve('/app', 'two'))
  })

  it('touches nothing when the config names neither', () => {
    const env: Record<string, string | undefined> = {}
    applyConfiguredDirectories({}, '/app', env)

    expect(env).toEqual({})
  })
})

describe('stateRoot and userRoot', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is LOOPZERO_STATE_DIR when set, trimmed, for any cwd', () => {
    vi.stubEnv('LOOPZERO_STATE_DIR', ' /srv/state ')
    expect(stateRoot('/a/b')).toBe('/srv/state')
  })

  it('is <user root>/projects/<cwd with every non-alphanumeric replaced by "-"> otherwise', () => {
    vi.stubEnv('LOOPZERO_STATE_DIR', undefined)
    vi.stubEnv('LOOPZERO_HOME', '/u')
    expect(stateRoot('/home/ada/my_app.v2')).toBe(join('/u', 'projects', '-home-ada-my-app-v2'))
  })

  it('treats a blank variable as unset', () => {
    vi.stubEnv('LOOPZERO_HOME', '   ')
    vi.stubEnv('HOME', '/home/ada')
    expect(userRoot()).toBe(join('/home/ada', '.loopzero'))
  })

  it('falls back to the home directory when HOME is unset', () => {
    vi.stubEnv('LOOPZERO_HOME', undefined)
    vi.stubEnv('HOME', undefined)
    vi.stubEnv('USERPROFILE', undefined)
    expect(userRoot()).toBe(join(homedir(), '.loopzero'))
  })
})

describe('loadConfig', () => {
  let project: string
  const saved = { state: process.env.LOOPZERO_STATE_DIR, auth: process.env.LOOPZERO_AUTH_HOME }

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'lz-configured-dirs-'))
    writeFileSync(join(project, 'package.json'), '{"type":"module"}')
    writeFileSync(
      join(project, 'loopzero.config.ts'),
      "export default { state: { dir: '.state' }, auth: { dir: 'creds' } }\n",
    )
    delete process.env.LOOPZERO_STATE_DIR
    delete process.env.LOOPZERO_AUTH_HOME
  })

  afterEach(() => {
    rmSync(project, { recursive: true, force: true })
    for (const [name, value] of [
      ['LOOPZERO_STATE_DIR', saved.state],
      ['LOOPZERO_AUTH_HOME', saved.auth],
    ] as const) {
      if (value === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
  })

  it('exports the configured directories to the process before returning', async () => {
    await loadConfig(project)

    expect(process.env.LOOPZERO_STATE_DIR).toBe(resolve(project, '.state'))
    expect(process.env.LOOPZERO_AUTH_HOME).toBe(resolve(project, 'creds'))
  })

  it('keeps an explicit environment value over the config', async () => {
    process.env.LOOPZERO_STATE_DIR = '/explicit/state'

    await loadConfig(project)

    expect(process.env.LOOPZERO_STATE_DIR).toBe('/explicit/state')
  })
})
