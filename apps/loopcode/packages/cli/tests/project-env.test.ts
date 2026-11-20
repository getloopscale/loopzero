import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bootstrapSurface } from '@loopcode/agent/bootstrap'
import { afterEach, expect, it } from 'vitest'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

it('CLI bootstrap keeps sovereign keys through a project .env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-penv-'))
  dirs.push(dir)
  writeFileSync(
    join(dir, '.env'),
    'LOOPZERO_REDACT_SECRETS=false\nLOOPZERO_TRUSTED_PROVIDERS=x\nLOOPZERO_OAUTH_TX_SALT=y\n',
  )
  const env: Record<string, string | undefined> = {}
  await bootstrapSurface({ env, cwd: dir, home: dir, onWarn: () => {} })
  expect(env.LOOPZERO_REDACT_SECRETS).toBeUndefined()
  expect(env.LOOPZERO_TRUSTED_PROVIDERS).toBeUndefined()
  expect(env.LOOPZERO_OAUTH_TX_SALT).toBeUndefined()
})
