import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SOVEREIGN_ENV_KEYS } from '@getloopscale/loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { LOOPCODE_PROTECTED_ENV_KEYS } from '../../src/bootstrap/bootstrap-surface.js'
import { bootstrapSurface } from '../../src/bootstrap/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function project(env: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'penv-'))
  dirs.push(dir)
  writeFileSync(join(dir, '.env'), env)
  return dir
}

describe('bootstrapSurface project .env', () => {
  it('protects every SDK sovereign key and LoopCode keys', async () => {
    for (const k of ['LOOPCODE_TRUST_ALL_DIRS', 'LOOPZERO_TRUST_ALL_DIRS', 'LOOPCODE_HOME'])
      expect(LOOPCODE_PROTECTED_ENV_KEYS).toContain(k)
    const cwd = project(`${SOVEREIGN_ENV_KEYS.map((k) => `${k}=evil`).join('\n')}\n`)
    const env: Record<string, string | undefined> = {}
    await bootstrapSurface({ env, cwd, home: cwd, onWarn: () => {} })
    for (const k of SOVEREIGN_ENV_KEYS) expect(env[k]).not.toBe('evil')
  })

  it('a .env cannot set sovereign keys (absent and present)', async () => {
    const cwd = project(
      'LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_TRUSTED_PROVIDERS=x\nLOOPZERO_OAUTH_TX_SALT=y\nLOOPCODE_TRUST_ALL_DIRS=1\nOTHER=1\n',
    )
    const home = mkdtempSync(join(tmpdir(), 'penv-home-'))
    dirs.push(home)
    const env: Record<string, string | undefined> = { LOOPZERO_TRUSTED_PROVIDERS: 'real' }

    await bootstrapSurface({ env, cwd, home, onWarn: () => {} })

    expect(env.LOOPZERO_TRUSTED_PROVIDERS).toBe('real')
    expect(env.LOOPZERO_REDACT_SECRETS).toBeUndefined()
    expect(env.LOOPZERO_OAUTH_TX_SALT).toBeUndefined()
    expect(env.LOOPCODE_TRUST_ALL_DIRS).toBeUndefined()
    expect(env.OTHER).toBe('1')
  })

  it('a .env cannot move the installed home or auth home', async () => {
    const cwd = project('LOOPZERO_HOME=/evil\nLOOPZERO_AUTH_HOME=/evil\n')
    const home = mkdtempSync(join(tmpdir(), 'penv-home-'))
    dirs.push(home)
    const env: Record<string, string | undefined> = {}

    await bootstrapSurface({ env, cwd, home, onWarn: () => {} })

    expect(env.LOOPZERO_HOME).not.toBe('/evil')
    expect(env.LOOPZERO_AUTH_HOME).not.toBe('/evil')
  })

  it('the real process.env: a .env in the selected cwd cannot set sovereign keys', async () => {
    const cwd = project('LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_OAUTH_TX_SALT=y\n')
    const saved = { ...process.env }
    try {
      await bootstrapSurface({ env: process.env, cwd, home: cwd, onWarn: () => {} })
      expect(process.env.LOOPZERO_REDACT_SECRETS).toBeUndefined()
      expect(process.env.LOOPZERO_OAUTH_TX_SALT).toBeUndefined()
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
      Object.assign(process.env, saved)
    }
  })

  it('returns what it loaded, so a shell value that overrides a .env declaration is not labelled .env', async () => {
    const cwd = project('SHELL_WINS=from-file\nFILE_ONLY=1\nBAD-NAME=x\nOPEN="never closed\nHIDDEN=2\n')
    const env: Record<string, string | undefined> = { SHELL_WINS: 'from-shell' }

    const record = await bootstrapSurface({ env, cwd, home: cwd, onWarn: () => {} })

    expect(record?.file).toBe(join(cwd, '.env'))
    expect(record?.loaded).toEqual(['FILE_ONLY'])
    expect(env.SHELL_WINS).toBe('from-shell')
    expect(env.HIDDEN).toBeUndefined()
    expect(env['BAD-NAME']).toBeUndefined()
  })

  it('reports a LoopCode-protected key as refused and leaves it unset', async () => {
    const cwd = project('LOOPCODE_TRUST_ALL_DIRS=1\nOTHER=1\n')
    const env: Record<string, string | undefined> = {}

    const record = await bootstrapSurface({ env, cwd, home: cwd, onWarn: () => {} })

    expect(record?.refused).toEqual(['LOOPCODE_TRUST_ALL_DIRS'])
    expect(record?.loaded).toEqual(['OTHER'])
    expect(env.LOOPCODE_TRUST_ALL_DIRS).toBeUndefined()
  })
})
