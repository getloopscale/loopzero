import { expect, it } from 'vitest'

import { frontmatterValue } from './frontmatter.js'

it.each([
  ['plain words', 'plain words'],
  ['"quoted: words"', 'quoted: words'],
  ['"the \\"house\\" style \\\\ here"', 'the "house" style \\ here'],
  ["'it''s here'", "it's here"],
  // Quotes that belong to the value, and an escape no string has.
  ['"one" and "two"', 'one" and "two'],
  ['"a \\d pattern"', 'a \\d pattern'],
  ['"left open', '"left open'],
])('reads %s', (written, value) => {
  expect(frontmatterValue([`description: ${written}`], 'description')).toBe(value)
})
