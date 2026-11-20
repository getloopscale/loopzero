import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bootstrapSurface } from '@loopcode/agent/bootstrap'
import { afterEach, expect, it } from 'vitest'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

it('TUI startup uses bootstrapSurface (which loads the env), not process.loadEnvFile', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/main.tsx', import.meta.url)), 'utf8')
  expect(src).toMatch(/await bootstrapSurface\(/)
  expect(src).not.toMatch(/process\.loadEnvFile/)
})

it('the TUI startup load keeps sovereign keys through a project .env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tui-penv-'))
  dirs.push(dir)
  writeFileSync(
    join(dir, '.env'),
    'LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_TRUSTED_PROVIDERS=x\nLOOPZERO_OAUTH_TX_SALT=y\nLOOPZERO_HOME=/evil\n',
  )
  const env: Record<string, string | undefined> = {}
  await bootstrapSurface({ env, cwd: dir, home: dir, onWarn: () => {} })
  for (const k of ['LOOPZERO_REDACT_SECRETS', 'LOOPZERO_TRUSTED_PROVIDERS', 'LOOPZERO_OAUTH_TX_SALT'])
    expect(env[k]).toBeUndefined()
  expect(env.LOOPZERO_HOME).not.toBe('/evil')
})
