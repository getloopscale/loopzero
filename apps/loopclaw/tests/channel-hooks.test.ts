import { describe, expect, it } from 'vitest'

import { parseAuthorizationPolicy } from '../src/authorization/policy.js'
import { channelHooks } from '../src/channel-hooks.js'
import { createUsageHook } from '../src/channels/usage-hook.js'

describe('channelHooks', () => {
  it('runs the owner policy first, then /pair and /controlui, before group activation', () => {
    const policy = parseAuthorizationPolicy({ LOOPCLAW_OWNERS: 'telegram:1', LOOPCLAW_DM_POLICY: 'open' })
    const names = channelHooks({ policy, write: () => undefined }).map((hook) => hook.name)
    expect(names).toEqual(['loopclaw-owner-policy', 'loopclaw-pair-command', 'loopclaw-control-ui-command', 'loopclaw-group-activation', 'loopclaw-help'])
  })

  it('answers /usage after the owner policy and group activation', () => {
    const policy = parseAuthorizationPolicy({ LOOPCLAW_OWNERS: 'telegram:1', LOOPCLAW_DM_POLICY: 'open' })
    const names = channelHooks({ policy, write: () => undefined, usage: createUsageHook().hook }).map((hook) => hook.name)
    expect(names).toEqual(['loopclaw-owner-policy', 'loopclaw-pair-command', 'loopclaw-control-ui-command', 'loopclaw-group-activation', 'loopclaw-usage', 'loopclaw-help'])
  })
})
