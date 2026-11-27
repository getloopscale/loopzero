import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { parseDiscoveryMode, LoopClawDiscoveryError } from '../src/discovery/publisher.js'

function refusal(value: string): Error {
  try {
    parseDiscoveryMode({ LOOPCLAW_MDNS: value })
  } catch (error) {
    return error as Error
  }
  throw new Error(`parseDiscoveryMode accepted LOOPCLAW_MDNS=${value}`)
}

/** FR-004 (B-513): the three accepted states of LOOPCLAW_MDNS, and the refusal of every other value. */
describe('parseDiscoveryMode', () => {
  it('LOOPCLAW_MDNS unset, empty or on means announce', () => {
    expect(parseDiscoveryMode({})).toBe('on')
    expect(parseDiscoveryMode({ LOOPCLAW_MDNS: '' })).toBe('on')
    expect(parseDiscoveryMode({ LOOPCLAW_MDNS: '  ' })).toBe('on')
    expect(parseDiscoveryMode({ LOOPCLAW_MDNS: 'on' })).toBe('on')
  })

  it('LOOPCLAW_MDNS=off turns discovery off', () => {
    expect(parseDiscoveryMode({ LOOPCLAW_MDNS: 'off' })).toBe('off')
    expect(parseDiscoveryMode({ LOOPCLAW_MDNS: ' off ' })).toBe('off')
  })

  it('any other LOOPCLAW_MDNS stops with LoopClawConfigError naming the variable and on/off, without the value', () => {
    for (const value of ['false', 'ON', '0', 'yes']) {
      const error = refusal(value)
      expect(error).toBeInstanceOf(LoopClawConfigError)
      expect((error as LoopClawConfigError).variable).toBe('LOOPCLAW_MDNS')
      expect(error.message).toMatch(/LOOPCLAW_MDNS/)
      expect(error.message).toMatch(/on or off/)
      expect(error.message).not.toContain(value)
    }
  })
})

describe('LoopClawDiscoveryError', () => {
  it('a discovery error carries the cause, its code and its route', () => {
    const cause = Object.assign(new Error('x'), { code: 'EACCES' })
    const error = new LoopClawDiscoveryError(cause, 'answer')
    expect(error.name).toBe('LoopClawDiscoveryError')
    expect(error.code).toBe('EACCES')
    expect(error.route).toBe('answer')
    expect(error.cause).toBe(cause)
    expect(error.message).toBe('LAN discovery failed: EACCES (answer)')

    expect(new LoopClawDiscoveryError(new Error('no code'), 'socket').code).toBe('UNKNOWN')
    expect(new LoopClawDiscoveryError('a string', 'publish').code).toBe('UNKNOWN')
    expect(new LoopClawDiscoveryError({ code: -13 }, 'socket').code).toBe('UNKNOWN')
    expect(new LoopClawDiscoveryError({ code: '' }, 'socket').code).toBe('UNKNOWN')
  })
})
