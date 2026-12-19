import { realpathSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * LoopClaw imports `loopzero-sdk` itself and through `loopzero-agents`, and both must load the same
 * copy. The SDK keeps state per module (the `Cron` registry, the diagnostics sink) and its error
 * classes are checked with `instanceof`, so a second copy splits that state: a job the scheduler in
 * `loopzero-agents` registered was missing from the `Cron` LoopClaw reads, and the npm bundle would
 * carry the SDK twice.
 *
 * pnpm makes one copy per set of resolved peers. `loopzero-sdk` 0.9.0 accepts the 3.x OpenTelemetry
 * line beside 2.x as optional peers, so a workspace package that declares none resolves them from
 * the root manifest, and the root has to stay on the line LoopClaw pins for the copies to match.
 */
const root = join(import.meta.dirname, '..')
const sdkSeenFrom = (dir: string): string => realpathSync(join(dir, 'node_modules', 'loopzero-sdk'))

describe('the loopzero-sdk LoopClaw loads', () => {
  it('is the copy loopzero-agents loads', () => {
    const agents = realpathSync(join(root, 'node_modules', 'loopzero-agents'))
    expect(sdkSeenFrom(root)).toBe(sdkSeenFrom(agents))
  })
})
