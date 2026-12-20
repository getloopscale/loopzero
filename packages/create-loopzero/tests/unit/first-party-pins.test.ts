import { describe, expect, it } from 'vitest'

import { pinFirstPartyVersions } from '../../src/first-party-pins.js'

const MANIFEST = `{
  "dependencies": {
    "loopzero": "^0.14.1",
    "loopzero-agents": "^0.11.0",
    "loopzero-sdk": "^0.15.0",
    "react": "^19.0.0"
  }
}
`

describe('pinFirstPartyVersions', () => {
  it('pins each first-party dependency to a caret on the version built with the scaffolder', () => {
    const pinned = pinFirstPartyVersions(MANIFEST, {
      loopzero: '0.15.0',
      'loopzero-agents': '0.12.3',
    })
    expect(JSON.parse(pinned)).toEqual({
      dependencies: {
        loopzero: '^0.15.0',
        'loopzero-agents': '^0.12.3',
        'loopzero-sdk': '^0.15.0',
        react: '^19.0.0',
      },
    })
  })

  it('does not let a short name rewrite a longer one that starts with it', () => {
    const pinned = pinFirstPartyVersions(MANIFEST, { loopzero: '0.15.0' })
    expect(JSON.parse(pinned).dependencies['loopzero-agents']).toBe('^0.11.0')
  })

  it('keeps the template pin when the built version is a prerelease', () => {
    expect(pinFirstPartyVersions(MANIFEST, { loopzero: '0.15.0-next.0' })).toBe(MANIFEST)
  })

  it('leaves a manifest that names none of the packages unchanged', () => {
    expect(
      pinFirstPartyVersions('{ "dependencies": { "react": "^19.0.0" } }', { loopzero: '0.15.0' }),
    ).toBe('{ "dependencies": { "react": "^19.0.0" } }')
  })
})
