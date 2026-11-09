import { describe, expect, it } from 'vitest'

import { projectRelativeExcludes } from '../vitest.config.js'

describe('LoopBot factory test exclusions', () => {
  it('translates explicitly excluded repository paths to project paths', () => {
    expect(projectRelativeExcludes([
      '--exclude', 'apps/loopbot/tests/sandbox-confinement.test.ts',
      '--exclude', 'apps/loopbot/tests/live/tools.live.test.ts',
    ])).toEqual(['tests/sandbox-confinement.test.ts', 'tests/live/tools.live.test.ts'])
  })

  it('adds no exclusions unless this project was explicitly excluded', () => {
    expect(projectRelativeExcludes([])).toEqual([])
    expect(projectRelativeExcludes([
      'apps/loopbot/tests/telemetry.test.ts',
      '--exclude', 'packages/agents/tests/unit/sandbox.test.ts',
      '--exclude', '**/tests/other.test.ts',
      '--exclude',
    ])).toEqual([])
  })
})
