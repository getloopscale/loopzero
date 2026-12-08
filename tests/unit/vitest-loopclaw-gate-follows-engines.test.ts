import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { nodeSupportsLoopClaw } from '../../vitest.config'

/**
 * vitest.config.ts leaves the LoopClaw project out on a Node below LoopClaw's `engines.node`. The
 * check is hand-written, so it must agree with the declared range at every boundary: when the range
 * moved to `^22.18.0 || >=24.11.0` (getloopscale/loopzero#36), nothing else would have noticed a
 * gate still letting Node 22.16 through. The table is written for that range; the first case fails
 * when the range changes, so the table is rewritten with it.
 */
const RANGE = '^22.18.0 || >=24.11.0'

const SUPPORTED: ReadonlyArray<readonly [string, boolean]> = [
  ['20.19.0', false],
  ['22.12.0', false],
  ['22.16.0', false],
  ['22.17.9', false],
  ['22.18.0', true],
  ['22.23.5', true],
  ['23.8.0', false],
  ['24.0.0', false],
  ['24.10.9', false],
  ['24.11.0', true],
  ['25.0.0', true],
  ['26.1.0', true],
]

describe('the LoopClaw project gate in vitest.config.ts', () => {
  it('is written for the range apps/loopclaw/package.json declares', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../apps/loopclaw/package.json', import.meta.url), 'utf8'),
    ) as { engines: { node: string } }
    expect(pkg.engines.node).toBe(RANGE)
  })

  it.each(SUPPORTED)('on Node %s answers %s', (version, expected) => {
    expect(nodeSupportsLoopClaw(version)).toBe(expected)
  })
})
