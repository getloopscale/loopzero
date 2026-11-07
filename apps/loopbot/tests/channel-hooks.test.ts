import { describe, expect, it } from 'vitest'

import { parseAuthorizationPolicy } from '../src/authorization/policy.js'
import { channelHooks } from '../src/channel-hooks.js'
import { createUsageHook } from '../src/channels/usage-hook.js'

describe('channelHooks', () => {
  it('runs the owner policy before group activation', () => {
    const policy = parseAuthorizationPolicy({ LOOPBOT_OWNERS: 'telegram:1', LOOPBOT_DM_POLICY: 'open' })
    const names = channelHooks({ policy, write: () => undefined }).map((hook) => hook.name)
    expect(names).toEqual(['loopbot-owner-policy', 'loopbot-group-activation', 'loopbot-help'])
  })

  it('answers /usage third, after the owner policy (B-400)', () => {
    const policy = parseAuthorizationPolicy({ LOOPBOT_OWNERS: 'telegram:1', LOOPBOT_DM_POLICY: 'open' })
    const names = channelHooks({ policy, write: () => undefined, usage: createUsageHook().hook }).map((hook) => hook.name)
    expect(names).toEqual(['loopbot-owner-policy', 'loopbot-group-activation', 'loopbot-usage', 'loopbot-help'])
  })
})
