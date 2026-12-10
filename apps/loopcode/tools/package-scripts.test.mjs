import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

/**
 * `uninstall:local` removes the link `install:local` made (getloopscale/loopzero#69). Until 0.29.0
 * it unlinked `loopcode`, while `npm link` links the package by its name, `lpzcode`, so the link stayed.
 */
describe('the local install scripts', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  it('unlinks the package that install:local links', () => {
    expect(manifest.scripts['install:local']).toContain('npm link')
    expect(manifest.scripts['uninstall:local']).toBe(`npm unlink -g ${manifest.name}`)
  })
})
