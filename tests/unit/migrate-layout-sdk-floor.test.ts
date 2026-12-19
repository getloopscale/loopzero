import { describe, expect, it } from 'vitest'

import { layoutSdkRefusal } from '../../packages/loopzero/src/cli/commands/migrate/layout-sdk-floor.js'

describe('the loopzero-sdk that loopzero migrate layout runs on', () => {
  it('refuses an SDK that does not export the state root, naming the version and the fix', () => {
    const refusal = layoutSdkRefusal('0.8.0')
    expect(refusal).toContain('loopzero-sdk 0.8.0')
    expect(refusal).toContain('npm install loopzero-sdk@^0.15.0')
  })

  it('refuses a project with no loopzero-sdk installed', () => {
    expect(layoutSdkRefusal(undefined)).toContain('npm install loopzero-sdk@^0.15.0')
  })

  it('runs on 0.15.0 and later', () => {
    expect(layoutSdkRefusal('0.15.0')).toBeUndefined()
    expect(layoutSdkRefusal('0.16.2')).toBeUndefined()
  })
})
