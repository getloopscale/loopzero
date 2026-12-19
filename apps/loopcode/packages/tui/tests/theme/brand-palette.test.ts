import { describe, expect, it } from 'vitest'
import type { LoopZeroThemeOverride } from 'loopzero-tui'
import { BRAND, THEMES } from '../../src/theme/theme.js'

/** The override this product hands the provider for a base, on top of the toolkit's palette. */
function overrideFor(base: 'dark' | 'light' | 'no-color'): LoopZeroThemeOverride {
  const prop = THEMES[base]
  if (typeof prop !== 'object' || prop === null || !('override' in prop) || prop.override === undefined) {
    throw new Error(`THEMES.${base} carries no override`)
  }
  return prop.override
}

describe('the LoopScale palette', () => {
  it('colours a dark terminal with the dark brand tokens', () => {
    expect(overrideFor('dark')).toMatchObject({
      status: { error: '#E8705F', success: '#5DB98A', warning: '#E6C84F' },
      role: { user: { prefix: '#C4E34F' }, system: { prefix: '#9BA29F' } },
      toolStatus: { running: { color: '#C4E34F' }, success: { color: '#5DB98A' }, failed: { color: '#E8705F' } },
      code: { keyword: '#7FA8D9', comment: '#9BA29F' },
    })
  })

  it('colours a light terminal with the light brand tokens, whose olive keeps contrast on paper', () => {
    expect(overrideFor('light')).toMatchObject({
      status: { error: '#B3372A', success: '#1F7A4F', warning: '#7A6200' },
      role: { user: { prefix: '#556B00' } },
      toolStatus: { running: { color: '#556B00' } },
      code: { keyword: '#2C5E99' },
    })
  })

  it('adds no colour to a terminal that asked for none', () => {
    const theme = overrideFor('no-color')
    expect(theme.status).toBeUndefined()
    expect(theme.code).toBeUndefined()
    expect(theme.diff).toBeUndefined()
    expect(theme.role?.user?.prefix).toBe('')
    expect(theme.toolStatus?.running).toBeUndefined()
  })

  it('keeps the product glyphs on every base', () => {
    for (const base of ['dark', 'light', 'no-color'] as const) {
      expect(overrideFor(base).role?.assistant?.glyph).toBe('•  ')
    }
  })

  it('draws the banner accent from the same tokens', () => {
    expect(BRAND.dark.accent).toBe('#C4E34F')
    expect(BRAND.light.accent).toBe('#556B00')
  })
})
