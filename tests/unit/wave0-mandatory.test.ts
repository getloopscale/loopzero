import { describe, it, expect, beforeAll } from 'vitest'
import { loadConfig } from 'loopzero'
import path from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

// Each project below is built here, so the Wave 0 contract owns its own inputs instead of
// depending on a checked-in demo app.
const TEMP_DIR = mkdtempSync(path.join(tmpdir(), 'loopzero-wave0-'))

beforeAll(() => {
  const invalidConfigDir = path.join(TEMP_DIR, 'invalid-config')
  mkdirSync(path.join(invalidConfigDir, 'app'), { recursive: true })
  writeFileSync(path.join(invalidConfigDir, 'package.json'), '{ "type": "module" }')
  writeFileSync(
    path.join(invalidConfigDir, 'loopzero.config.ts'),
    "export default { port: 'not-a-port' }\n",
  )
})

describe('Wave 0 Mandatory Tests', () => {
  // Test 2 — Invalid config fails with clear error
  it('should fail with clear error on invalid config', async () => {
    await expect(loadConfig(path.join(TEMP_DIR, 'invalid-config'))).rejects.toThrow(/port/)
  })
})
