import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { loopclawVersion } from '../src/version.js'

/**
 * The version every surface reports (`loopclaw --version`, the update page and the ACP
 * `initialize` answer). Until 2026-12-10 the ACP answer carried a fixed `0.1.0` whatever was installed.
 */
const pkg = (dir: string, manifest: object): void => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
}

describe('loopclawVersion', () => {
  it('reads the app manifest from a compiled module one level down', () => {
    const app = mkdtempSync(join(tmpdir(), 'loopclaw-version-'))
    pkg(app, { name: 'loopclaw', version: '9.8.7' })

    expect(loopclawVersion(join(app, 'dist'))).toBe('9.8.7')
  })

  it('reads it from a module two levels down, past a manifest of another package', () => {
    const app = mkdtempSync(join(tmpdir(), 'loopclaw-version-'))
    pkg(app, { name: 'loopclaw', version: '1.2.3' })
    pkg(join(app, 'dist'), { name: 'something-else', version: '0.0.1' })

    expect(loopclawVersion(join(app, 'dist', 'control-plane'))).toBe('1.2.3')
  })

  it('answers unknown when no LoopClaw manifest is near', () => {
    expect(loopclawVersion(join(mkdtempSync(join(tmpdir(), 'loopclaw-version-')), 'a', 'b'))).toBe('unknown')
  })

  it('reports the version of this checkout from the source tree', async () => {
    const { version } = (await import('../package.json', { with: { type: 'json' } })).default as { version: string }

    expect(loopclawVersion()).toBe(version)
  })
})
