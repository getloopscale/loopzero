import { describe, it, expect } from 'vitest'

describe('buildManifest + writeManifest (live)', () => {
  it('produces a valid manifest for empty services (Wave 1 BC)', async () => {
    const { buildManifest, writeManifest, readManifest } =
      await import('../../packages/loopzero/src/services/index.js')
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const tmp = mkdtempSync(join(tmpdir(), 'wave2-build-test-'))
    try {
      const m = buildManifest({})
      writeManifest(tmp, m)
      const re = readManifest(tmp)
      expect(re?.version).toBe(1)
      expect(re?.services).toEqual([])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('produces populated manifest for non-empty services', async () => {
    const { buildManifest, writeManifest, readManifest } =
      await import('../../packages/loopzero/src/services/index.js')
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')

    const tmp = mkdtempSync(join(tmpdir(), 'wave2-build-test-'))
    try {
      const m = buildManifest({
        agent: {
          runtime: 'python',
          port: 8001,
          proxy: '/api/agent',
          dev: 'uvicorn main:app',
          start: 'uvicorn main:app --workers 4',
          healthcheck: '/health',
          cors: false,
          passSetCookie: false,
        },
      })
      writeManifest(tmp, m)
      const re = readManifest(tmp)
      expect(re?.services).toHaveLength(1)
      expect(re?.services[0]?.name).toBe('agent')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
