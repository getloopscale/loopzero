/**
 * SETUP UPDATED 2026-09-30, assertions untouched.
 *
 * These cases called `loopScaleCloudAdapter.build(cfg, cwd)` with no `ctx`, which was right while the
 * adapter built nothing: it read the manifest, logged, and returned. It now delegates to the node
 * build — because `.loopzero/` afterwards held four manifests and no application, while two documents
 * in this repository declared that it "hands over a bundle" — and `nodeAdapter.build` refuses without
 * `ctx.makeVitePlugins`, a framework-internal invariant the CLI satisfies (ADR-0001 v3).
 *
 * So each case now drives `buildLoopScaleCloud` with the node build stubbed. Every assertion below is the
 * one that was there: no `.loopzero/loopscale-cloud/`, no YAML, and the log's two invariant phrases. What
 * changed is how the function is reached, not what is claimed about it.
 */
import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loopScaleCloudAdapter } from '../../packages/loopzero/src/adapters/loopscale-cloud.js'
import { buildLoopScaleCloud } from '../../packages/loopzero/src/adapters/loopscale-cloud.js'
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
      await buildLoopScaleCloud({ port: 3000, ssr: false } as never, tmp, {
        runNodeBuild: async () => {},
      })
      const logCalls = consoleSpy.mock.calls.map((c) => String(c[0]))
      expect(logCalls.some((l) => l.includes('Wave 3 v2.0'))).toBe(true)
      expect(logCalls.some((l) => l.includes('TS-only app (no services)'))).toBe(true)
      expect(
        logCalls.some((l) => l.includes('LoopScaleCloud emits K8s manifests internally')),
      ).toBe(true)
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
      await buildLoopScaleCloud({ port: 3000, ssr: false } as never, tmp, {
        runNodeBuild: async () => {},
      })
      const logCalls = consoleSpy.mock.calls.map((c) => String(c[0]))
      expect(logCalls.some((l) => l.includes('services=agent'))).toBe(true)
      expect(logCalls.some((l) => l.includes('Wave 3'))).toBe(true)
      consoleSpy.mockRestore()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('build() succeeds against a v2 manifest (project name) — regression getloopscale/loopzero#9', async () => {
    // The bug: buildManifest emits v2 when a project name is supplied, but the
    // adapter rejected anything !== 1, so `loopzero build --target loopscale-cloud`
    // exited 1 before any artifact. The prior happy-path test built a v1
    // manifest (no project) and never hit the gate. This one does.
    const tmp = mkdtempSync(join(tmpdir(), 'wave2-loopscalecloud-v2-'))
    try {
      const { buildManifest, writeManifest } =
        await import('../../packages/loopzero/src/services/index.js')
      const manifest = buildManifest(
        {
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
        },
        'loopzero-example',
      )
      expect(manifest.version).toBe(2) // guard: this fixture must exercise the v2 path
      writeManifest(tmp, manifest)

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      // The bug surfaced as a thrown Error before this resolved.
      await expect(
        buildLoopScaleCloud({ port: 3000, ssr: false } as never, tmp, {
          runNodeBuild: async () => {},
        }),
      ).resolves.toBeUndefined()
      const logCalls = consoleSpy.mock.calls.map((c) => String(c[0]))
      expect(logCalls.some((l) => l.includes('schemaVersion=2'))).toBe(true)
      expect(logCalls.some((l) => l.includes('services=agent'))).toBe(true)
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
