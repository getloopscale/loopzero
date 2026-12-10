import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The gateway options LoopClaw's own authorization, session-key and channel-loop code will drop for. */
describe('the pinned loopzero-gateway', () => {
  const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
  // Bundled into the npm package, so pinned among the devDependencies (tools/build-npm.mjs).
  const pinned = manifest.devDependencies['loopzero-gateway'] ?? manifest.dependencies['loopzero-gateway'] ?? ''

  it('is pinned exactly at 0.1.0 or newer', () => {
    const [major, minor] = pinned.split('.').map(Number)
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/)
    expect(major === 0 ? (minor ?? 0) >= 1 : (major ?? 0) > 0).toBe(true)
  })

  it('ships the access-policy messages, scoped keys and reconnect options', () => {
    const dts = readFileSync(
      join(__dirname, '..', 'node_modules', 'loopzero-gateway', 'dist', 'index.d.ts'),
      'utf8',
    )
    for (const name of ['pairingOff', 'failedSave', 'invalidCode', 'retryFalse']) {
      expect(dts).toContain(name)
    }
  })
})
