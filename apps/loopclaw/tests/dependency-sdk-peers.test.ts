import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { satisfies } from 'semver'
import { describe, expect, it } from 'vitest'

/**
 * Every package LoopClaw pins that peers on `loopzero-sdk` accepts the SDK LoopClaw pins. LoopClaw
 * 0.4.0 was packed on `loopzero-sdk` 0.4.1 beside `loopzero-acp` 0.1.2, `loopzero-memory-loopmem`
 * 0.1.2 and `loopzero-storage-postgres` 0.1.1, which peer `^0.3.0`, and `npm install loopclaw`
 * answered with three "ERESOLVE overriding peer dependency" warnings: those add-ons ran on an SDK
 * they were not built for. Read from the installed manifests, so the check follows the pins.
 */
const root = join(import.meta.dirname, '..')
const manifest = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }

describe('the SDK LoopClaw pins', () => {
  it('is inside the loopzero-sdk peer range of every dependency that declares one', () => {
    // The npm package bundles the devDependencies its code imports (tools/build-npm.mjs).
    const { dependencies, devDependencies } = manifest(root)
    const own = { ...dependencies, ...devDependencies }
    const sdk = own['loopzero-sdk']
    expect(sdk, 'LoopClaw pins loopzero-sdk').toMatch(/^\d+\.\d+\.\d+$/)
    const refused: string[] = []
    for (const name of Object.keys(own)) {
      const peer = manifest(join(root, 'node_modules', name)).peerDependencies?.['loopzero-sdk']
      if (peer !== undefined && !satisfies(sdk!, peer)) refused.push(`${name} peers ${peer}`)
    }
    expect(refused, `loopzero-sdk ${sdk} is refused by`).toEqual([])
  })
})
