import { describe, expect, it } from 'vitest'

import { LoopBotConfigError } from '../src/control-plane/errors.js'
import { parseDiscoveryMode, LoopBotDiscoveryError } from '../src/discovery/publisher.js'

function refusal(value: string): Error {
  try {
    parseDiscoveryMode({ LOOPBOT_MDNS: value })
  } catch (error) {
    return error as Error
  }
  throw new Error(`parseDiscoveryMode accepted LOOPBOT_MDNS=${value}`)
}

/** FR-004 (B-513): the three accepted states of LOOPBOT_MDNS, and the refusal of every other value. */
describe('parseDiscoveryMode', () => {
  it('LOOPBOT_MDNS unset, empty or on means announce', () => {
    expect(parseDiscoveryMode({})).toBe('on')
    expect(parseDiscoveryMode({ LOOPBOT_MDNS: '' })).toBe('on')
    expect(parseDiscoveryMode({ LOOPBOT_MDNS: '  ' })).toBe('on')
    expect(parseDiscoveryMode({ LOOPBOT_MDNS: 'on' })).toBe('on')
  })

  it('LOOPBOT_MDNS=off turns discovery off', () => {
    expect(parseDiscoveryMode({ LOOPBOT_MDNS: 'off' })).toBe('off')
    expect(parseDiscoveryMode({ LOOPBOT_MDNS: ' off ' })).toBe('off')
  })

  it('any other LOOPBOT_MDNS stops with LoopBotConfigError naming the variable and on/off, without the value', () => {
    for (const value of ['false', 'ON', '0', 'yes']) {
      const error = refusal(value)
      expect(error).toBeInstanceOf(LoopBotConfigError)
      expect((error as LoopBotConfigError).variable).toBe('LOOPBOT_MDNS')
      expect(error.message).toMatch(/LOOPBOT_MDNS/)
      expect(error.message).toMatch(/on or off/)
      expect(error.message).not.toContain(value)
    }
  })
})

describe('LoopBotDiscoveryError', () => {
  it('a discovery error carries the cause, its code and its route', () => {
    const cause = Object.assign(new Error('x'), { code: 'EACCES' })
    const error = new LoopBotDiscoveryError(cause, 'answer')
    expect(error.name).toBe('LoopBotDiscoveryError')
    expect(error.code).toBe('EACCES')
    expect(error.route).toBe('answer')
    expect(error.cause).toBe(cause)
    expect(error.message).toBe('LAN discovery failed: EACCES (answer)')

    expect(new LoopBotDiscoveryError(new Error('no code'), 'socket').code).toBe('UNKNOWN')
    expect(new LoopBotDiscoveryError('a string', 'publish').code).toBe('UNKNOWN')
    expect(new LoopBotDiscoveryError({ code: -13 }, 'socket').code).toBe('UNKNOWN')
    expect(new LoopBotDiscoveryError({ code: '' }, 'socket').code).toBe('UNKNOWN')
  })
})
