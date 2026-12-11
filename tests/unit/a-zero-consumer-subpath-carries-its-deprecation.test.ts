import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * B-211, second DoD bullet: `docs/adr/0007` and `packages/http/src` agree on how many
 * zero-consumer subpaths exist.
 *
 * They did not. Three `loopzero-http` subpaths had no consumer; the source carried two
 * `@deprecated` markers. ADR 0007 measured the third on 2026-09-20 and said, in its own
 * correction, that extending an accepted decision to a symbol nobody argued about would be
 * widening it rather than applying it — so it registered the third rather than absorbing it.
 *
 * This asserts the agreement mechanically: every subpath recorded as having no consumer must be
 * answered in the source. A subpath added to this list fails here until it is decided.
 */
const ZERO_CONSUMER_SUBPATHS: ReadonlyMap<string, string> = new Map([
  ['loopzero-http/action-encryption', 'packages/http/src/action-encryption.ts'],
  ['loopzero-http/server-inserted-html', 'packages/http/src/server-inserted-html.ts'],
  ['loopzero-http/css-resource', 'packages/http/src/css-resource.ts'],
])

describe('a zero-consumer subpath carries its deprecation', () => {
  it('test_every_zero_consumer_http_subpath_is_deprecated_in_source', () => {
    const undeclared = [...ZERO_CONSUMER_SUBPATHS]
      .filter(
        ([, path]) => !readFileSync(join(process.cwd(), path), 'utf8').includes('@deprecated'),
      )
      .map(([subpath, path]) => `${subpath} (${path})`)

    expect(
      undeclared,
      `these subpaths have no consumer and the source says nothing:\n${undeclared.join('\n')}`,
    ).toEqual([])
  })
})
