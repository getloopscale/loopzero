/**
 * Plan v1.2 T2.3 (cutover-deep-review-hardening) — services.json v2 emit
 * tests. Covers project + type propagation.
 */
import { describe, it, expect } from 'vitest'

import { buildManifest } from '../../packages/loopzero/src/services/index.js'
import type { ServicesConfig } from '../../packages/loopzero/src/services/index.js'

const PYTHON_SERVICE = {
  runtime: 'python' as const,
  port: 8001,
  proxy: '/api/agent',
  dev: 'uvicorn main:app',
  start: 'uvicorn main:app --workers 4',
  healthcheck: '/health',
  cors: false,
  passSetCookie: false,
}

describe('services.json v2 emit', () => {
  it('buildManifest with project emits version 2 + project field', () => {
    const cfg: ServicesConfig = { agent: PYTHON_SERVICE }
    const m = buildManifest(cfg, 'myapp')
    expect(m.version).toBe(2)
    if (m.version !== 2) throw new Error('narrow')
    expect(m.project).toBe('myapp')
  })

  it('buildManifest without project emits v1 (deprecated path)', () => {
    const cfg: ServicesConfig = { agent: PYTHON_SERVICE }
    const m = buildManifest(cfg)
    expect(m.version).toBe(1)
    expect(m).not.toHaveProperty('project')
  })

  it('buildManifest preserves service `type` when set', () => {
    const cfg: ServicesConfig = {
      worker: { ...PYTHON_SERVICE, type: 'worker' },
    }
    const m = buildManifest(cfg, 'myapp')
    expect(m.services[0]?.type).toBe('worker')
  })

  it('buildManifest omits `type` field when not set (byte-identical v1 fixture)', () => {
    const cfg: ServicesConfig = { agent: PYTHON_SERVICE }
    const m = buildManifest(cfg)
    expect(m.services[0]).not.toHaveProperty('type')
  })

  it('empty project string falls back to v1 (treats as missing)', () => {
    const cfg: ServicesConfig = { agent: PYTHON_SERVICE }
    const m = buildManifest(cfg, '')
    expect(m.version).toBe(1)
  })
})
