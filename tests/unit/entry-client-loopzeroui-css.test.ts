import { describe, it, expect } from 'vitest'
import { generateEntryClient } from '../../packages/loopzero/src/router/entry.js'
import { generateEntryServer } from '../../packages/loopzero/src/router/entry-server.js'

describe('generateEntryClient — LoopZeroUI CSS injection (T2.2)', () => {
  it('imports styles.css when loopZeroUI enabled (default fonts: bundled)', () => {
    const out = generateEntryClient(false, { loopZeroUI: { fonts: 'bundled' } })
    expect(out).toContain("import 'loopzero-ui/styles.css'")
  })

  it('imports fonts.css bundled by default', () => {
    const out = generateEntryClient(false, { loopZeroUI: { fonts: 'bundled' } })
    expect(out).toContain("import 'loopzero-ui/fonts.css'")
  })

  it('imports fonts-cdn.css when configured', () => {
    const out = generateEntryClient(false, { loopZeroUI: { fonts: 'cdn' } })
    expect(out).toContain("import 'loopzero-ui/fonts-cdn.css'")
    expect(out).not.toContain("import 'loopzero-ui/fonts.css'")
  })

  it('no loopzero-ui imports when loopZeroUI disabled', () => {
    const out = generateEntryClient(false)
    expect(out).not.toContain('loopzero-ui')
  })

  it('preserves SSR variant (hydrateRoot) when loopZeroUI enabled', () => {
    const out = generateEntryClient(true, { loopZeroUI: { fonts: 'bundled' } })
    expect(out).toContain('hydrateRoot')
    expect(out).toContain("import 'loopzero-ui/styles.css'")
  })
})

describe('generateEntryServer — never emits CSS even with loopZeroUI enabled (EC-2)', () => {
  it('does NOT import styles.css even when streaming + ssr', () => {
    const out = generateEntryServer({ streaming: true })
    expect(out).not.toContain('loopzero-ui/styles.css')
    expect(out).not.toContain('loopzero-ui/fonts.css')
    expect(out).not.toContain('.css')
  })

  it('does NOT import anything from loopzero-ui (server has no client UI)', () => {
    const out = generateEntryServer()
    expect(out).not.toContain('loopzero-ui')
  })
})
