import { describe, expect, it } from 'vitest'

import { AGENT_ACTION_HEADERS, agentRequestHeaders } from '../../src/client-entry.js'

describe('@getloopscale/loopzero-agents/client agent request headers', () => {
  it('exports the CSRF action header', () => {
    expect(AGENT_ACTION_HEADERS['X-LoopZero-Action']).toBe('1')
  })

  it('merges x-loopzero-action case-insensitively, keeping the later value', () => {
    const merged = agentRequestHeaders(AGENT_ACTION_HEADERS, { 'x-loopzero-action': '0' })
    const keys = Object.keys(merged).filter((k) => k.toLowerCase() === 'x-loopzero-action')
    expect(keys).toEqual(['x-loopzero-action'])
    expect(merged['x-loopzero-action']).toBe('0')
  })
})
