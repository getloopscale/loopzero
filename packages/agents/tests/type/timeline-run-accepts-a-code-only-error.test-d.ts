/**
 * A run whose `wait()` reports an error with a code and no message still satisfies `TimelineRunResult`.
 *
 * getloopscale/loopzero#102 added `error` to the result a timeline turn reads. Declared with only an
 * optional `message`, it was a weak type, and TypeScript refused any run whose `error` named a
 * `code` alone ("has no properties in common"), so an app's own run type stopped compiling.
 *
 * COMPILE-TIME assertion: `tsc -p packages/agents/tsconfig.test.json --noEmit` fails when the
 * declaration regresses.
 */
import { describe, expectTypeOf, it } from 'vitest'

import type { TimelineRunResult } from '../../src/bridge/timeline-turn.js'

interface CodeOnlyRunResult {
  readonly status: string
  readonly error?: { readonly code?: string }
}

describe('TimelineRunResult', () => {
  it('accepts a run whose error carries only a code', () => {
    expectTypeOf<CodeOnlyRunResult>().toExtend<TimelineRunResult>()
  })
})
