import { describe, it, expect, beforeAll } from 'vitest'
import { loadConfig, LoopZeroConfigError } from 'loopzero'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Every project this file loads is built here. The valid and invalid ones used to come from
// `fixtures/basic-valid-app` and `fixtures/invalid-config`, removed with the rest of `fixtures/`.
const TEMP_DIR = path.join(tmpdir(), `loopzero-test-${Date.now()}`)

beforeAll(() => {
  // Temp dir without loopzero.config.ts
  mkdirSync(path.join(TEMP_DIR, 'no-config'), { recursive: true })

  // A valid project: app/ + server/ + an explicit config.
  const validDir = path.join(TEMP_DIR, 'basic-valid-app')
  mkdirSync(path.join(validDir, 'app'), { recursive: true })
  mkdirSync(path.join(validDir, 'server'), { recursive: true })
  writeFileSync(path.join(validDir, 'package.json'), '{ "type": "module" }')
  writeFileSync(
    path.join(validDir, 'loopzero.config.ts'),
    "export default { port: 3000, appDir: 'app', serverDir: 'server' }\n",
  )

  // A project whose config fails validation on `port`.
  const invalidDir = path.join(TEMP_DIR, 'invalid-config')
  mkdirSync(path.join(invalidDir, 'app'), { recursive: true })
  writeFileSync(path.join(invalidDir, 'package.json'), '{ "type": "module" }')
  writeFileSync(path.join(invalidDir, 'loopzero.config.ts'), "export default { port: 'not-a-port' }\n")

  // Temp dir with config exporting null
  const nullDir = path.join(TEMP_DIR, 'null-config')
  mkdirSync(nullDir, { recursive: true })
  writeFileSync(path.join(nullDir, 'loopzero.config.ts'), 'export default null')

  // Temp dir with syntax error config
  const syntaxDir = path.join(TEMP_DIR, 'syntax-error-config')
  mkdirSync(syntaxDir, { recursive: true })
  writeFileSync(path.join(syntaxDir, 'loopzero.config.ts'), 'export default {{{')
})

describe('loadConfig', () => {
  it('should load and validate a valid config', async () => {
    const config = await loadConfig(path.join(TEMP_DIR, 'basic-valid-app'))
    expect(config.port).toBe(3000)
    expect(config.appDir).toBe('app')
    expect(config.serverDir).toBe('server')
  })

  it('should throw LoopZeroConfigError for invalid config', async () => {
    await expect(loadConfig(path.join(TEMP_DIR, 'invalid-config'))).rejects.toThrow(/port/)
  })

  it('should return defaults when config file is missing', async () => {
    const config = await loadConfig(path.join(TEMP_DIR, 'no-config'))
    expect(config.appDir).toBe('app')
    expect(config.serverDir).toBe('server')
    expect(config.port).toBe(3000)
  })

  it('should throw LoopZeroConfigError instance', async () => {
    try {
      await loadConfig(path.join(TEMP_DIR, 'invalid-config'))
      expect.unreachable('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(LoopZeroConfigError)
    }
  })

  it('should throw LoopZeroConfigError for config with syntax error (EC-2)', async () => {
    try {
      await loadConfig(path.join(TEMP_DIR, 'syntax-error-config'))
      expect.unreachable('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(LoopZeroConfigError)
      expect((e as LoopZeroConfigError).message).toContain('loopzero.config.ts')
    }
  })

  it('should throw clear message when config exports null (EC-6)', async () => {
    await expect(loadConfig(path.join(TEMP_DIR, 'null-config'))).rejects.toThrow(
      /must use export default defineConfig/,
    )
  })
})
