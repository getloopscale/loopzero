import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

interface Manifest {
  version: string
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Manifest
const host = read(new URL('../package.json', import.meta.url).pathname)
const require_ = createRequire(import.meta.url)
const upper = (range: string) => Number(/<\s*(\d+)/.exec(range)?.[1])
const hostSdkCeiling = upper(host.peerDependencies?.['loopzero-sdk'] ?? '')

/** `version` is inside `range`, a `>=a.b.c <d.e.f` range as every peer here declares one. */
const numbers = (version: string) => version.split('.').map(Number)
const compare = (x: string, y: string) => {
  const [a, b] = [numbers(x), numbers(y)]
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0)
  return 0
}
const satisfies = (version: string, range: string) => {
  const bounds = /^>=\s*(\d+\.\d+\.\d+)\s+<\s*(\d+\.\d+\.\d+)$/.exec(range.trim())
  if (bounds === null || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(
      `cannot compare ${version} with the peer range ${range}; expected >=a.b.c <d.e.f and a plain version`,
    )
  }
  return compare(version, bounds[1]!) >= 0 && compare(version, bounds[2]!) < 0
}

const sdkCeilingOf = (name: string) =>
  upper(read(require_.resolve(`${name}/package.json`)).peerDependencies?.['loopzero-sdk'] ?? '')

// Peers from other repositories arrive from npm at a pinned version and carry their own SDK range.
// A sibling linked with `workspace:` is released from this repository alongside the host.
const hostPeers = Object.keys(host.peerDependencies ?? {}).filter(
  (name) =>
    name.startsWith('loopzero-') &&
    name !== 'loopzero-sdk' &&
    !(host.devDependencies?.[name] ?? '').startsWith('workspace:'),
)

describe('the host peer ranges can resolve together under npm', () => {
  it.each(hostPeers)('%s declares an SDK ceiling that covers the host range', (name) => {
    // The version installed is the dev pin in an ordinary install and the range floor in the
    // Dependency Gate's floor leg (#156): either way it must be one the host's peer range admits.
    const installed = read(require_.resolve(`${name}/package.json`)).version
    expect(satisfies(installed, host.peerDependencies?.[name] ?? '')).toBe(true)
    expect(sdkCeilingOf(name)).toBeGreaterThanOrEqual(hostSdkCeiling)
  })

  it('does not depend on loopzero-gateway-agent, whose SDK peer cap cannot resolve with the host range', () => {
    const declared = [
      ...Object.keys(host.peerDependencies ?? {}),
      ...Object.keys(host.devDependencies ?? {}),
    ]
    expect(declared).not.toContain('loopzero-gateway-agent')
  })
})
