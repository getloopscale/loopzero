import { describe, expect, it } from 'vitest'

import { loopClawAgentOptions } from '../src/agent/create-agent.js'
import { untrustedContentSendOptions } from '../src/agent/untrusted-content.js'

describe('the untrusted content options are the agent default, not a per-send option', () => {
  it('every agent carries them as sendDefaults', () => {
    const options = loopClawAgentOptions({ model: 'm', apiKey: 'k' })

    expect(options.sendDefaults).toEqual(untrustedContentSendOptions())
    expect(options.sendDefaults.toolResultGuard).toEqual({ delimit: true })
  })
})
