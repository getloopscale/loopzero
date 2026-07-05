/**
 * T1.1 — Assert that loopzero/packages/loopzero/package.json declares
 * @getloopscale/loopzero-ui as an optional peerDependency.
 *
 * This pins ADR 0018 (loopzero/docs/adr/0018-getloopscale-ui-vite-plugin-contract-versionado.md):
 * the contract between loopzero and @getloopscale/loopzero-ui is VERSIONED and declared,
 * not implicit. The range here is the install-time gate; the runtime gate
 * is the contract test at tests/integration/contract-getloopscale-ui-vite-plugin.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, it, expect } from 'vitest'

const PKG_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'packages',
  'loopzero',
  'package.json',
)

interface LoopZeroPackageJson {
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

describe('loopzero/packages/loopzero/package.json — @getloopscale/loopzero-ui peerDep contract (ADR 0018)', () => {
  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf-8')) as LoopZeroPackageJson

  it('should declare @getloopscale/loopzero-ui in peerDependencies', () => {
    // Given the contract VERSIONADO decision in ADR 0018,
    // When we read the package.json,
    // Then @getloopscale/loopzero-ui must appear as a declared peer.
    expect(pkg.peerDependencies).toBeDefined()
    expect(pkg.peerDependencies?.['@getloopscale/loopzero-ui']).toBeDefined()
  })

  it('should declare a caret OR-range for @getloopscale/loopzero-ui that includes the current 1.x line', () => {
    // Given that @getloopscale/loopzero-ui shipped its first stable major (1.0.0) in the
    // AI-exclusive pivot (2026-07-03), and the default `create-loopzero` template
    // pins `@getloopscale/loopzero-ui@^1.0.0`,
    // When we declare the range,
    // Then it MUST be a `||`-joined series of caret pins (each `^X.Y.Z`, optional
    // pre-release suffix) that INCLUDES the published 1.x line — otherwise a fresh
    // `npx create-loopzero` fails `npm install` with ERESOLVE (npm is strict on
    // optional-peer conflicts; pnpm is lenient). The historical 0.x lines stay in
    // the OR for existing consumers (ADR 0018: the gate is caret pins, explicitly
    // OR-joined per validated line — never an open range).
    const range = pkg.peerDependencies?.['@getloopscale/loopzero-ui'] ?? ''
    const parts = range.split('||').map((p) => p.trim())
    expect(parts.length).toBeGreaterThan(0)
    for (const part of parts) {
      expect(part, `each OR clause must be a caret pin: ${part}`).toMatch(
        // eslint-disable-next-line security/detect-unsafe-regex -- single optional group, no nested quantifiers, false positive
        /^\^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$/,
      )
    }
    expect(parts, 'range must cover the published @getloopscale/loopzero-ui 1.x line').toContain('^1.0.0')
  })

  it('should mark @getloopscale/loopzero-ui as optional in peerDependenciesMeta', () => {
    // Given that @getloopscale/loopzero-ui is opt-in (templates api-only/postgres skip it),
    // When the consumer omits the dep,
    // Then no install-time error should fire — only mismatch warns.
    expect(pkg.peerDependenciesMeta?.['@getloopscale/loopzero-ui']?.optional).toBe(true)
  })
})
