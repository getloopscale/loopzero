import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loopScaleCloudAdapter } from '../../packages/loopzero/src/adapters/loopscale-cloud.js'
import { VALID_TARGETS } from '../../packages/loopzero/src/adapters/types.js'

describe('T2.3 — loopscale-cloud adapter (Wave 3 v2.0 thin)', () => {
  it('VALID_TARGETS includes "loopscale-cloud"', () => {
    expect(VALID_TARGETS).toContain('loopscale-cloud')
  })

  it('adapter name is "loopscale-cloud"', () => {
    expect(loopScaleCloudAdapter.name).toBe('loopscale-cloud')
  })

  it('build() succeeds with null manifest (empty services)', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wave2-loopscalecloud-'))
    try {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      await loopScaleCloudAdapter.build({ port: 3000, ssr: false } as never, tmp)
      const logCalls = consoleSpy.mock.calls.map((c) => String(c[0]))
      expect(logCalls.some((l) => l.includes('Wave 3 v2.0'))).toBe(true)
      expect(logCalls.some((l) => l.includes('TS-only app (no services)'))).toBe(true)
      expect(logCalls.some((l) => l.includes('LoopScaleCloud emits K8s manifests internally'))).toBe(
        true,
      )
      consoleSpy.mockRestore()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('build() logs service names when manifest has services', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'wave2-loopscalecloud-'))
    try {
      const { buildManifest, writeManifest } =
        await import('../../packages/loopzero/src/services/index.js')
      writeManifest(
        tmp,
        buildManifest({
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
        }),
      )

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      await loopScaleCloudAdapter.build({ port: 3000, ssr: false } as never, tmp)
      const logCalls = consoleSpy.mock.calls.map((c) => String(c[0]))
      expect(logCalls.some((l) => l.includes('services=agent'))).toBe(true)
      expect(logCalls.some((l) => l.includes('Wave 3'))).toBe(true)
      consoleSpy.mockRestore()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('loopscale-cloud is registered in the Adapter Registry (replaces former switch case)', () => {
    // T1.1 (architecture-medium-deferrals plan, ADR D1) — the switch in
    // runAdapterBuild was replaced by `adapters/registry.ts`. Assertion shifts
    // from "case 'loopscale-cloud'" in build.ts to "'loopscale-cloud':" key in registry.ts.
    const registryTs = readFileSync(
      join(__dirname, '../../packages/loopzero/src/adapters/registry.ts'),
      'utf-8',
    )
    expect(registryTs).toMatch(/['"]loopscale-cloud['"]\s*:/)
    expect(registryTs).toMatch(/loopScaleCloudAdapter/)
  })
})
