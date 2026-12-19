/**
 * M48 T2.2 — unit tests for the dependency-free caret checker that both the contract-test drift
 * guard and the boot-time fail-fast rely on. The live drift these guard: SDK 3.5.0 must NOT satisfy
 * the `^4.0.1` framework floor (it did, silently, via the stale root hoist).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  SUPPORTED_SDK_RANGE,
  satisfiesSdkRange,
} from '../../packages/loopzero/src/server/agent/sdk-compat.js'

describe('satisfiesSdkRange', () => {
  it('test_accepts_patch_and_minor_within_caret', () => {
    expect(satisfiesSdkRange('4.0.1', '^4.0.1')).toBe(true)
    expect(satisfiesSdkRange('4.0.2', '^4.0.1')).toBe(true)
    expect(satisfiesSdkRange('4.3.0', '^4.0.1')).toBe(true)
  })

  it('test_rejects_below_floor_and_next_major', () => {
    expect(satisfiesSdkRange('4.0.0', '^4.0.1')).toBe(false)
    expect(satisfiesSdkRange('3.5.0', '^4.0.1')).toBe(false) // the exact live drift
    expect(satisfiesSdkRange('5.0.0', '^4.0.1')).toBe(false)
  })

  it('test_or_joined_caret_series_passes_on_any_clause', () => {
    expect(satisfiesSdkRange('1.2.0', '^0.14.0 || ^1.0.0')).toBe(true)
    expect(satisfiesSdkRange('0.14.3', '^0.14.0 || ^1.0.0')).toBe(true)
    expect(satisfiesSdkRange('0.15.0', '^0.14.0 || ^1.0.0')).toBe(false)
  })

  it('test_zero_major_caret_locks_the_minor', () => {
    expect(satisfiesSdkRange('0.11.5', '^0.11.0')).toBe(true)
    expect(satisfiesSdkRange('0.12.0', '^0.11.0')).toBe(false)
  })

  it('test_prerelease_never_satisfies_a_stable_caret', () => {
    expect(satisfiesSdkRange('4.0.2-next.1', '^4.0.1')).toBe(false)
    expect(satisfiesSdkRange('4.0.2-next.1', '^4.0.2-next.0')).toBe(true)
  })

  it('test_supported_range_equals_the_declared_peer_range', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(__dirname, '../../packages/loopzero/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> }
    expect(SUPPORTED_SDK_RANGE).toBe(pkg.peerDependencies['loopzero-sdk'])
  })

  it('test_supported_range_rejects_sdk_below_the_peer_floor', () => {
    // 0.15.0 is the floor of the loopzero-agents this package depends on, and the first SDK whose
    // `loopzero-sdk/persistence` exports the `stateRoot` and `userRoot` that `loopzero migrate layout`
    // imports (SDK CHANGELOG 0.15.0).
    expect(SUPPORTED_SDK_RANGE).toBe('>=0.15.0 <1.0.0')
    expect(satisfiesSdkRange('0.0.1', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('0.1.0', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('0.8.0', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('0.14.0', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('0.15.0', SUPPORTED_SDK_RANGE)).toBe(true)
    expect(satisfiesSdkRange('0.99.0', SUPPORTED_SDK_RANGE)).toBe(true)
    expect(satisfiesSdkRange('1.0.0', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('16.0.0', SUPPORTED_SDK_RANGE)).toBe(false)
    expect(satisfiesSdkRange('0.2.0-next.1', SUPPORTED_SDK_RANGE)).toBe(false)
  })
})
