/**
 * M48 T3.2 — the boot-time fail-fast. Turns the per-request lazy `SDK_NOT_INSTALLED` event
 * (`sdk-adapter.ts:509`) into a LOUD boot failure when the installed `loopzero-sdk` is present but
 * outside the supported range. `resolveVersion` is injected so the test drives found/absent/below-floor
 * without mocking module resolution (DIP).
 */
import { describe, expect, it } from 'vitest'

import {
  assertSdkCompatible,
  SdkIncompatibleError,
} from '../../packages/loopzero/src/cli/commands/start/assert-sdk-compatible.js'

describe('assertSdkCompatible', () => {
  it('test_no_throw_when_version_satisfies_floor', () => {
    expect(() => assertSdkCompatible({ resolveVersion: () => '0.18.0' })).not.toThrow()
  })

  it('test_throws_typed_error_when_below_floor', () => {
    let thrown: unknown
    try {
      assertSdkCompatible({ resolveVersion: () => '0.0.9' })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(SdkIncompatibleError)
    expect((thrown as SdkIncompatibleError).code).toBe('SDK_INCOMPATIBLE')
    expect((thrown as SdkIncompatibleError).found).toBe('0.0.9')
    expect((thrown as Error).message).toContain('0.0.9')
    expect((thrown as Error).message).toContain('>=0.18.0 <1.0.0')
  })

  it('test_throws_typed_error_on_0_0_1_below_the_peer_floor', () => {
    let thrown: unknown
    try {
      assertSdkCompatible({ resolveVersion: () => '0.0.1' })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(SdkIncompatibleError)
    expect((thrown as SdkIncompatibleError).found).toBe('0.0.1')
    expect((thrown as SdkIncompatibleError).required).toBe('>=0.18.0 <1.0.0')
  })

  it('test_no_throw_across_the_low_minors', () => {
    for (const v of ['0.18.0', '0.18.9'])
      expect(() => assertSdkCompatible({ resolveVersion: () => v }), v).not.toThrow()
  })

  it('test_throws_below_the_floor_of_the_agents_dependency', () => {
    for (const v of ['0.1.0', '0.4.1', '0.8.0', '0.14.0', '0.17.9'])
      expect(() => assertSdkCompatible({ resolveVersion: () => v }), v).toThrow(
        SdkIncompatibleError,
      )
  })

  it('test_no_throw_across_the_high_minors', () => {
    for (const v of ['0.19.0', '0.20.0', '0.99.9'])
      expect(() => assertSdkCompatible({ resolveVersion: () => v }), v).not.toThrow()
  })

  it('test_throws_typed_error_at_the_1_0_ceiling', () => {
    let thrown: unknown
    try {
      assertSdkCompatible({ resolveVersion: () => '1.0.0' })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(SdkIncompatibleError)
    expect((thrown as SdkIncompatibleError).found).toBe('1.0.0')
  })

  it('test_no_throw_when_absent_and_not_required (api-only app, optional peer)', () => {
    expect(() => assertSdkCompatible({ resolveVersion: () => undefined })).not.toThrow()
  })

  it('test_throws_when_absent_and_required', () => {
    expect(() => assertSdkCompatible({ required: true, resolveVersion: () => undefined })).toThrow(
      SdkIncompatibleError,
    )
  })
})
