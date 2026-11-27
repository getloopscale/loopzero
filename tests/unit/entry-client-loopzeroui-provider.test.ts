import { describe, it, expect } from 'vitest'
import { generateEntryClient } from '../../packages/loopzero/src/router/entry.js'

describe('generateEntryClient — LoopZeroUIProvider wrap (T2.3)', () => {
  it('imports LoopZeroUIProvider from loopzero-ui when enabled', () => {
    const out = generateEntryClient(false, {
      loopZeroUI: { fonts: 'bundled', theme: 'loopscale' },
    })
    expect(out).toContain("import { LoopZeroUIProvider } from 'loopzero-ui'")
  })

  it('wraps RouterProvider in LoopZeroUIProvider when enabled', () => {
    const out = generateEntryClient(false, {
      loopZeroUI: { fonts: 'bundled', theme: 'loopscale' },
    })
    expect(out).toContain('LoopZeroUIProvider')
    // The render call should nest RouterProvider inside LoopZeroUIProvider
    const tuiIdx = out.indexOf('LoopZeroUIProvider')
    const rpIdx = out.indexOf('RouterProvider', tuiIdx)
    expect(rpIdx).toBeGreaterThan(tuiIdx)
  })

  it('uses default theme loopscale when not specified', () => {
    const out = generateEntryClient(false, { loopZeroUI: { fonts: 'bundled' } })
    expect(out).toContain('loopscale')
  })

  it('respects custom theme', () => {
    const out = generateEntryClient(false, {
      loopZeroUI: { fonts: 'bundled', theme: 'noir' },
    })
    expect(out).toContain('noir')
  })

  it('does NOT wrap when loopZeroUI disabled', () => {
    const out = generateEntryClient(false)
    expect(out).not.toContain('LoopZeroUIProvider')
    expect(out).not.toContain('loopzero-ui')
  })

  it('preserves SSR variant (hydrateRoot) with LoopZeroUIProvider wrap', () => {
    const out = generateEntryClient(true, {
      loopZeroUI: { fonts: 'bundled', theme: 'loopscale' },
    })
    expect(out).toContain('hydrateRoot')
    expect(out).toContain('LoopZeroUIProvider')
  })
})
