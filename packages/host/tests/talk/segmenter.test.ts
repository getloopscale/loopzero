import { describe, expect, it } from 'vitest'

import {
  createUtteranceSegmenter,
  decodeWav,
  encodeWav,
  type PcmAudio,
} from '../../src/talk/index.js'

const RATE = 16_000

const silence = (ms: number): Int16Array => new Int16Array((RATE * ms) / 1000)

/** A 220 Hz tone at about -12 dBFS: loud enough to be speech to an energy detector. */
const tone = (ms: number): Int16Array =>
  Int16Array.from({ length: (RATE * ms) / 1000 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / RATE)),
  )

function feed(chunks: Int16Array[], options: { silenceMs?: number; maxUtteranceMs?: number } = {}) {
  const utterances: PcmAudio[] = []
  let starts = 0
  const segmenter = createUtteranceSegmenter({
    sampleRate: RATE,
    onSpeechStart: () => starts++,
    onUtterance: (utterance) => utterances.push(utterance),
    ...options,
  })
  // In 100 ms pieces, as a client posts them, so frames straddle chunk edges.
  for (const chunk of chunks) {
    for (let offset = 0; offset < chunk.length; offset += 1600)
      segmenter.push(chunk.slice(offset, offset + 1600))
  }
  return { utterances, starts: () => starts, segmenter }
}

describe('createUtteranceSegmenter', () => {
  it('ends an utterance after the pause and reports its onset once', () => {
    const { utterances, starts } = feed([silence(500), tone(800), silence(900)])
    expect(starts()).toBe(1)
    expect(utterances).toHaveLength(1)
    const seconds = utterances[0]!.samples.length / RATE
    // The tone, the pre-roll before it and the pause that ended it.
    expect(seconds).toBeGreaterThan(0.8)
    expect(seconds).toBeLessThan(0.8 + 0.3 + 0.7 + 0.05)
  })

  it('keeps an utterance open across a pause shorter than silenceMs', () => {
    const { utterances } = feed([silence(300), tone(400), silence(400), tone(400), silence(900)])
    expect(utterances).toHaveLength(1)
  })

  it('splits two utterances separated by a long pause', () => {
    const { utterances, starts } = feed([
      silence(300),
      tone(400),
      silence(900),
      tone(400),
      silence(900),
    ])
    expect(starts()).toBe(2)
    expect(utterances).toHaveLength(2)
  })

  it('drops a click shorter than minSpeechMs', () => {
    const { utterances } = feed([silence(300), tone(100), silence(900)])
    expect(utterances).toHaveLength(0)
  })

  it('cuts an utterance at maxUtteranceMs even without a pause', () => {
    const { utterances } = feed([silence(200), tone(2500)], { maxUtteranceMs: 1000 })
    expect(utterances.length).toBeGreaterThanOrEqual(1)
    expect(utterances[0]!.samples.length / RATE).toBeLessThanOrEqual(1.01)
  })

  it('emits the utterance in progress on flush', () => {
    const { utterances, segmenter } = feed([silence(300), tone(600)])
    expect(segmenter.speaking()).toBe(true)
    segmenter.flush()
    expect(utterances).toHaveLength(1)
  })
})

describe('WAV', () => {
  it('round-trips mono 16-bit PCM', () => {
    const samples = Int16Array.of(0, 1, -1, 32767, -32768)
    expect(decodeWav(encodeWav({ samples, sampleRate: 24_000 }))).toEqual({
      samples,
      sampleRate: 24_000,
    })
  })

  it('refuses a file that is not RIFF/WAVE, and a stereo one', () => {
    expect(() => decodeWav(new Uint8Array(20))).toThrow(
      expect.objectContaining({ code: 'invalid_wav' }),
    )
    const stereo = encodeWav({ samples: Int16Array.of(1, 2), sampleRate: 8000 })
    new DataView(stereo.buffer).setUint16(22, 2, true)
    expect(() => decodeWav(stereo)).toThrow(expect.objectContaining({ code: 'unsupported_wav' }))
  })
})
