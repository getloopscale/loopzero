import { describe, expect, it } from 'vitest'

import { plainText } from './plain-text.js'

describe('plainText', () => {
  it('shows the words of a link without its address', () => {
    expect(plainText('- [Three launches](https://example.com/a_(b)) today')).toBe(
      'Three launches today',
    )
  })

  it('drops the marks and joins the lines', () => {
    expect(plainText('# Draft\n\n> **One** `business` day')).toBe('Draft One business day')
  })

  it('keeps a mark that is part of the text', () => {
    expect(plainText('set LLM_MODEL when 5 > 3, see #42')).toBe('set LLM_MODEL when 5 > 3, see #42')
  })
})
