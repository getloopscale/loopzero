import { describe, expect, it } from 'vitest'
import { accentFor } from '../../src/theme/theme.js'

describe('the brand accent', () => {
  it('is lime on a dark terminal', () => {
    expect(accentFor('dark')).toBe('#C4E34F')
  })

  it('is the olive that keeps contrast on a light terminal', () => {
    expect(accentFor('light')).toBe('#556B00')
  })

  it('is lime when the base carries no color of its own', () => {
    expect(accentFor('no-color')).toBe('#C4E34F')
  })
})
