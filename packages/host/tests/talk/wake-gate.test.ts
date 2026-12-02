import { describe, expect, it } from 'vitest'

import { createWakeGate, type WakeGateState } from '../../src/talk-capture/wake-gate.js'

const RATE = 16_000

/** Samples numbered from `start`, so a test can tell exactly which ones were sent. */
const numbered = (start: number, count: number): Int16Array =>
  Int16Array.from({ length: count }, (_, i) => (start + i) % 32_768)

function recordingGate(preRollMs = 1000) {
  const sent: Int16Array[] = []
  const states: WakeGateState[] = []
  const gate = createWakeGate({
    sampleRate: RATE,
    preRollMs,
    send: (samples) => sent.push(samples),
    onStateChange: (state) => states.push(state),
  })
  const sentSamples = (): number[] => sent.flatMap((chunk) => Array.from(chunk))
  return { gate, sent, states, sentSamples }
}

describe('createWakeGate', () => {
  it('sends zero samples while no wake phrase was detected, however long the audio runs', () => {
    const { gate, sent } = recordingGate()
    for (let second = 0; second < 30; second++) gate.push(numbered(second * RATE, RATE))
    expect(sent).toHaveLength(0)
    expect(gate.state).toBe('listening')
  })

  it('on a detection sends only the last preRollMs of audio, then streams what follows', () => {
    const { gate, sentSamples, states } = recordingGate(500)
    gate.push(numbered(0, 3 * RATE))
    gate.open()
    gate.push(numbered(3 * RATE, 4000))
    const preRoll = RATE / 2
    expect(sentSamples()).toEqual([
      ...Array.from(numbered(3 * RATE - preRoll, preRoll)),
      ...Array.from(numbered(3 * RATE, 4000)),
    ])
    expect(states).toEqual(['streaming'])
  })

  it('sends no more than was heard when the detection comes before preRollMs of audio', () => {
    const { gate, sentSamples } = recordingGate(2000)
    gate.push(numbered(0, 1200))
    gate.push(numbered(1200, 800))
    gate.open()
    expect(sentSamples()).toEqual(Array.from(numbered(0, 2000)))
  })

  it('keeps the pre-roll across many small pushes that wrap the buffer', () => {
    const { gate, sentSamples } = recordingGate(100)
    for (let i = 0; i < 97; i++) gate.push(numbered(i * 333, 333))
    gate.open()
    const end = 97 * 333
    const preRoll = RATE / 10
    expect(sentSamples()).toEqual(Array.from(numbered(end - preRoll, preRoll)))
  })

  it('stops sending on close and forgets the audio heard before it', () => {
    const { gate, sent, sentSamples, states } = recordingGate(1000)
    gate.push(numbered(0, RATE))
    gate.open()
    const before = sent.length
    gate.close()
    gate.push(numbered(RATE, RATE))
    expect(sent).toHaveLength(before)
    gate.open()
    // Only the second that came after the close is pre-roll now.
    expect(sentSamples().slice(-RATE)).toEqual(Array.from(numbered(RATE, RATE)))
    expect(states).toEqual(['streaming', 'listening', 'streaming'])
  })

  it('treats a second open while streaming as a no-op, so no pre-roll is sent twice', () => {
    const { gate, sent } = recordingGate(1000)
    gate.push(numbered(0, RATE))
    gate.open()
    gate.open()
    expect(sent).toHaveLength(1)
  })

  it('refuses a pre-roll that is not a positive number or longer than the audio a post may carry', () => {
    const send = (): void => undefined
    expect(() => createWakeGate({ sampleRate: RATE, preRollMs: 0, send })).toThrow(/preRollMs/)
    expect(() => createWakeGate({ sampleRate: RATE, preRollMs: 9000, send })).toThrow(/preRollMs/)
    expect(() => createWakeGate({ sampleRate: 0, preRollMs: 500, send })).toThrow(/sampleRate/)
  })
})
