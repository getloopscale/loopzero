import { describe, it, expect } from 'vitest'
import { prepareLoopScaleCloudArtifacts } from '../../packages/loopzero/src/services/index.js'
import type { ServicesManifest } from '../../packages/loopzero/src/services/index.js'

describe('T3.5 — LoopScaleCloud adapter scaffolding (Wave 2 stub)', () => {
  it('null manifest returns empty services', () => {
    const out = prepareLoopScaleCloudArtifacts(null)
    expect(out.manifestVersion).toBe(1)
    expect(out.services).toEqual([])
  })

  it('reads service names from manifest', () => {
    const m: ServicesManifest = {
      version: 1,
      services: [
        {
          name: 'agent',
          runtime: 'python',
          port: 8001,
          proxy: '/api/agent',
          dev: 'uvicorn main:app',
          start: 'uvicorn main:app --workers 4',
          healthcheck: '/health',
          cors: false,
          passSetCookie: false,
        },
        {
          name: 'worker',
          runtime: 'node',
          port: 8002,
          proxy: '/api/worker',
          dev: 'tsx watch src/index.ts',
          start: 'node dist/index.js',
          healthcheck: '/health',
          cors: false,
          passSetCookie: false,
        },
      ],
    }
    const out = prepareLoopScaleCloudArtifacts(m)
    expect(out.services).toEqual(['agent', 'worker'])
  })

  it('accepts a v2 manifest (project field) and reports manifestVersion 2 — issue #9', () => {
    // Regression for getloopscale/loopzero#9: buildManifest() emits v2 when a
    // project name is supplied, but the adapter rejected anything !== 1,
    // breaking `loopzero build --target loopscale-cloud` before any artifact.
    const m: ServicesManifest = {
      version: 2,
      project: 'loopzero-example',
      services: [
        {
          name: 'agent',
          runtime: 'python',
          port: 8001,
          proxy: '/api/agent',
          dev: 'uvicorn main:app',
          start: 'uvicorn main:app --workers 4',
          healthcheck: '/health',
          cors: false,
          passSetCookie: false,
        },
      ],
    }
    const out = prepareLoopScaleCloudArtifacts(m)
    expect(out.manifestVersion).toBe(2)
    expect(out.services).toEqual(['agent'])
  })

  it('throws on unexpected manifest version (Wave 3 forward-compat guard)', () => {
    const bogus = { version: 99, services: [] } as unknown as ServicesManifest
    expect(() => prepareLoopScaleCloudArtifacts(bogus)).toThrow(/unsupported manifest version/i)
  })

  it('does NOT yet emit K8s manifests (Wave 3)', () => {
    const m: ServicesManifest = { version: 1, services: [] }
    const out = prepareLoopScaleCloudArtifacts(m)
    expect(out.k8sManifests).toBeUndefined()
    expect(out.helmValues).toBeUndefined()
  })
})
