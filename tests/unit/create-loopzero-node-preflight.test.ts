import { describe, expect, it } from 'vitest'

import {
  assertNodeVersion,
  compareSemver,
  MIN_NODE_VERSION,
} from '../../packages/create-loopzero/src/preflight-node.js'

/**
 * T4.1 — Node ≥ 22.19 preflight in create-loopzero CLI.
 *
 * `loopzero-sdk` requires Node ≥ 22.19. Without preflight, users on older
 * Node hit cryptic `node:sqlite` / `better-sqlite3` ABI errors mid-chat
 * with no actionable diagnostic. This preflight runs at scaffold start
 * (D4: not at runtime in `loopzero dev`), prints a clear error, exits 1
 * before any FS write.
 *
 * The version comparator is a zero-dep helper (no `semver` package).
 */

describe('MIN_NODE_VERSION', () => {
  it('is exported and equals 22.19.0', () => {
    expect(MIN_NODE_VERSION).toBe('22.19.0')
  })
})

describe('compareSemver — major.minor.patch comparator', () => {
  it('returns < 0 when a < b', () => {
    expect(compareSemver('22.18.9', '22.19.0')).toBeLessThan(0)
    expect(compareSemver('20.19.2', '22.19.0')).toBeLessThan(0)
    expect(compareSemver('21.99.99', '22.0.0')).toBeLessThan(0)
  })
})

describe('assertNodeVersion', () => {
  it('throws on Node 22.18.9 (1 patch below minimum) with actionable message', () => {
    expect(() => assertNodeVersion('22.18.9')).toThrow(/nvm install 22/)
  })
})
