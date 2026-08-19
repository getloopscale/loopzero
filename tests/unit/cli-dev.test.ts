import { describe, it, expect, beforeAll } from 'vitest'
import { startDevServer } from '../../packages/loopzero/src/cli/commands/dev.js'
import path from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

/**
 * The happy path of `loopzero dev` — that it boots at all, serves `/`, assigns a port — has NO
 * automated coverage. A booting dev server needs an app whose `react` and `loopzero` imports
 * resolve, and a project created in a tmpdir resolves neither.
 *
 * What follows is the guard that needs no server.
 */ const TEMP_DIR = mkdtempSync(path.join(tmpdir(), 'loopzero-cli-dev-'))

beforeAll(() => {
  const noAppDir = path.join(TEMP_DIR, 'invalid-no-app')
  mkdirSync(noAppDir, { recursive: true })
  writeFileSync(path.join(noAppDir, 'loopzero.config.ts'), 'export default {}')
  writeFileSync(path.join(noAppDir, 'package.json'), '{ "type": "module" }')
})

describe('loopzero dev command', () => {
  it('should throw LoopZeroProjectError when app/ directory is missing', async () => {
    await expect(
      startDevServer(path.join(TEMP_DIR, 'invalid-no-app'), { port: 0 }),
    ).rejects.toThrow('Missing required directory: app/')
  })
})
