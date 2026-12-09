import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * LoopClaw installs without `@getloopscale/ui`. `loopzero-ui` 0.1.0 required it as a peer, which
 * is why LoopClaw declared a kit no file of its imports. Taking the kit out of LoopClaw's
 * dependencies is not enough on its own: npm and pnpm install a missing required peer by
 * themselves, so as long as a pinned `loopzero-*` package asks for the kit, `npm install loopclaw`
 * still fetches it. `loopzero-ui` dropped that peer in 0.3.
 */
const root = join(import.meta.dirname, '..')
const manifest = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }

describe('LoopClaw and @getloopscale/ui', () => {
  it('pins no loopzero package that peers on it', () => {
    const own = manifest(root).dependencies ?? {}
    const askers = Object.keys(own)
      .filter((name) => name.startsWith('loopzero'))
      .filter(
        (name) =>
          '@getloopscale/ui' in (manifest(join(root, 'node_modules', name)).peerDependencies ?? {}),
      )
    expect(askers).toEqual([])
  })

  it('does not declare it', () => {
    expect(manifest(root).dependencies ?? {}).not.toHaveProperty('@getloopscale/ui')
  })
})
