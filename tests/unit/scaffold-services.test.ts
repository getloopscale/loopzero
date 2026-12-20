import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  scaffoldServices,
  parseBackendFlags,
} from '../../packages/create-loopzero/src/scaffold-services.js'

let tmp: string

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'scaffold-services-test-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const BARE_LOOPZERO_CONFIG = `import { defineConfig } from 'loopzero'
export default defineConfig({
  port: 3000,
})
`

const BARE_PACKAGE_JSON = JSON.stringify(
  {
    name: 'my-app',
    private: true,
    dependencies: {
      loopzero: '^0.5.0',
    },
  },
  null,
  2,
)

describe('scaffoldServices', () => {
  it('no-op when backends array is empty', () => {
    writeFileSync(join(tmp, 'loopzero.config.ts'), BARE_LOOPZERO_CONFIG)
    writeFileSync(join(tmp, 'package.json'), BARE_PACKAGE_JSON)
    scaffoldServices({ targetDir: tmp, projectName: 'my-app', backends: [] })
    expect(existsSync(join(tmp, 'services'))).toBe(false)
    expect(readFileSync(join(tmp, 'loopzero.config.ts'), 'utf-8')).toBe(BARE_LOOPZERO_CONFIG)
  })

  it('--backend node scaffolds services/worker/src/index.ts using Hono', () => {
    writeFileSync(join(tmp, 'loopzero.config.ts'), BARE_LOOPZERO_CONFIG)
    writeFileSync(join(tmp, 'package.json'), BARE_PACKAGE_JSON)
    scaffoldServices({ targetDir: tmp, projectName: 'app', backends: ['node'] })
    const indexPath = join(tmp, 'services', 'worker', 'src', 'index.ts')
    expect(existsSync(indexPath)).toBe(true)
    const content = readFileSync(indexPath, 'utf-8')
    expect(content).toContain("from 'hono'")
    expect(content).toContain('/health')
    expect(content).toContain('traceparent')
  })

  it('--backend node creates package.json with hono dep', () => {
    writeFileSync(join(tmp, 'loopzero.config.ts'), BARE_LOOPZERO_CONFIG)
    writeFileSync(join(tmp, 'package.json'), BARE_PACKAGE_JSON)
    scaffoldServices({ targetDir: tmp, projectName: 'cool-app', backends: ['node'] })
    const pkgPath = join(tmp, 'services', 'worker', 'package.json')
    expect(existsSync(pkgPath)).toBe(true)
    expect(existsSync(`${pkgPath}.tmpl`)).toBe(false)
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      name: string
      dependencies: Record<string, string>
    }
    expect(pkg.name).toBe('cool-app-agent-node')
    expect(pkg.dependencies.hono).toBeDefined()
  })

  // EC-10: inject @hey-api/client-fetch
  it('--backend node injects @hey-api/client-fetch', () => {
    writeFileSync(join(tmp, 'loopzero.config.ts'), BARE_LOOPZERO_CONFIG)
    writeFileSync(join(tmp, 'package.json'), BARE_PACKAGE_JSON)
    scaffoldServices({ targetDir: tmp, projectName: 'app', backends: ['node'] })
    const pkg = JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf-8')) as {
      dependencies: Record<string, string>
    }
    expect(pkg.dependencies['@hey-api/client-fetch']).toBeDefined()
  })
})

describe('parseBackendFlags', () => {
  it('error message lists valid options (node)', () => {
    try {
      parseBackendFlags(['my-app', '--backend', 'rust'])
      throw new Error('should have thrown')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).toContain('node')
    }
  })
})
