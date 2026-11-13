import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SOVEREIGN_ENV_KEYS } from '@getloopscale/loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { loadProjectEnv, PROJECT_ENV_PROTECTED_KEYS } from '../../src/config/index.js'

const KEYS = ['LOOPZERO_REDACT_SECRETS', 'LOOPZERO_TRUSTED_PROVIDERS', 'LOOPZERO_OAUTH_TX_SALT']
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('loadProjectEnv', () => {
  it('protects every SDK sovereign key and LoopCode keys', () => {
    for (const k of SOVEREIGN_ENV_KEYS) expect(PROJECT_ENV_PROTECTED_KEYS).toContain(k)
    for (const k of ['LOOPCODE_TRUST_ALL_DIRS', 'LOOPZERO_TRUST_ALL_DIRS', 'LOOPCODE_HOME'])
      expect(PROJECT_ENV_PROTECTED_KEYS).toContain(k)
  })

  it('a .env cannot set sovereign keys (absent and present)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'penv-'))
    dirs.push(dir)
    const file = join(dir, '.env')
    writeFileSync(
      file,
      'LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_TRUSTED_PROVIDERS=x\nLOOPZERO_OAUTH_TX_SALT=y\nLOOPZERO_HOME=/evil\nOTHER=1\n',
    )
    const env: Record<string, string | undefined> = { LOOPZERO_TRUSTED_PROVIDERS: 'real' }
    loadProjectEnv(env, () => {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        const [k, v] = line.split('=')
        if (k) env[k] = v
      }
    })
    expect(env.LOOPZERO_TRUSTED_PROVIDERS).toBe('real')
    for (const k of KEYS.filter((k) => k !== 'LOOPZERO_TRUSTED_PROVIDERS'))
      expect(env[k]).toBeUndefined()
    expect(env.LOOPZERO_HOME).toBeUndefined()
    expect(env.OTHER).toBe('1')
  })

  it('real process.loadEnvFile in a temp cwd cannot set them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'penv-'))
    dirs.push(dir)
    writeFileSync(join(dir, '.env'), 'LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_OAUTH_TX_SALT=y\n')
    const prev = process.cwd()
    process.chdir(dir)
    try {
      loadProjectEnv()
      expect(process.env.LOOPZERO_REDACT_SECRETS).toBeUndefined()
      expect(process.env.LOOPZERO_OAUTH_TX_SALT).toBeUndefined()
    } finally {
      process.chdir(prev)
    }
  })
})
