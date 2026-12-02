import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readLoopPacing } from '../src/scheduler/loop-pacing.js'

describe('LOOPCLAW_LOOP_PACING_MIN', () => {
  it('keeps the one-minute minimum of a self-paced loop when unset or blank', () => {
    expect(readLoopPacing({})).toBeUndefined()
    expect(readLoopPacing({ LOOPCLAW_LOOP_PACING_MIN: '  ' })).toBeUndefined()
  })

  it('lowers the minimum to the duration it names', () => {
    expect(readLoopPacing({ LOOPCLAW_LOOP_PACING_MIN: '10s' })).toEqual({ minMs: 10_000 })
    expect(readLoopPacing({ LOOPCLAW_LOOP_PACING_MIN: '2m' })).toEqual({ minMs: 120_000 })
  })

  it.each(['soon', '0s', '10', '2h'])('refuses %j and names the variable', (value) => {
    const refusal = (() => {
      try {
        return readLoopPacing({ LOOPCLAW_LOOP_PACING_MIN: value })
      } catch (error) {
        return error
      }
    })()

    expect(refusal).toBeInstanceOf(LoopClawConfigError)
    expect(refusal).toMatchObject({ variable: 'LOOPCLAW_LOOP_PACING_MIN' })
  })
})
