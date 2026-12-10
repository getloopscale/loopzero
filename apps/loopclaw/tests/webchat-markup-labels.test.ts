import { readdirSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

/**
 * A label written straight into the markup skips the catalogue and stays English in every language.
 * The 2026-12-10 rerun found two in the pt-BR WebChat: the menu's close button and the list of
 * recent conversations (getloopscale/loopzero#58).
 */
describe('the WebChat markup', () => {
  const WEB_DIR = new URL('../web/', import.meta.url)
  /** Literals that read the same in every language: the product name and a code's sample shape. */
  const SAME_IN_EVERY_LANGUAGE = new Set(['WebChat', 'ABCD-EFGH'])

  it('takes every label a person reads or hears from the catalogue', () => {
    const literal = /\b(aria-label|title|placeholder|alt)="([^"]+)"/g
    const found = readdirSync(WEB_DIR)
      .filter((name) => name.endsWith('.tsx'))
      .flatMap((name) =>
        [...readFileSync(new URL(name, WEB_DIR), 'utf8').matchAll(literal)]
          .filter((match) => !SAME_IN_EVERY_LANGUAGE.has(match[2]!))
          .map((match) => `${name}: ${match[1]}="${match[2]}"`),
      )

    expect(found).toEqual([])
  })
})
