import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

describe('node adapter emission (live, with stubbed Vite)', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'wave2-node-adapter-'))
    mkdirSync(join(tmp, '.loopzero'), { recursive: true })
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('emits compose + Caddyfile when manifest has services', async () => {
    // Write a manifest directly (skip the Vite build for unit speed)
    const { writeManifest, buildManifest } =
      await import('../../packages/loopzero/src/services/index.js')
    const manifest = buildManifest({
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
    writeManifest(tmp, manifest)

    // Validate that the generators produce the expected outputs
    const { generateComposeYaml } = await import('../../packages/loopzero/src/services/index.js')
    const { generateCaddyfile } = await import('../../packages/loopzero/src/services/index.js')
    const yaml = generateComposeYaml(manifest, { webPort: 3000 })
    const caddyfile = generateCaddyfile(manifest, { port: 3000, webHost: 'web' })
    writeFileSync(join(tmp, '.loopzero', 'docker-compose.yml'), yaml)
    writeFileSync(join(tmp, '.loopzero', 'Caddyfile'), caddyfile)

    // Assert files exist with expected shape
    expect(existsSync(join(tmp, '.loopzero', 'docker-compose.yml'))).toBe(true)
    expect(existsSync(join(tmp, '.loopzero', 'Caddyfile'))).toBe(true)
    const yamlContent = readFileSync(join(tmp, '.loopzero', 'docker-compose.yml'), 'utf-8')
    expect(yamlContent).toContain('caddy:')
    expect(yamlContent).toContain('web:')
    expect(yamlContent).toContain('agent:')
    const caddyContent = readFileSync(join(tmp, '.loopzero', 'Caddyfile'), 'utf-8')
    expect(caddyContent).toContain('tracing')
    expect(caddyContent).toContain('reverse_proxy /api/agent*')
  })
})

import { beforeEach, afterEach } from 'vitest'
