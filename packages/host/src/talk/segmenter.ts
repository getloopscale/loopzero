import { requirePositive } from './talk-error.js'
import type { PcmAudio } from './wav.js'

/** Options of {@link createUtteranceSegmenter}. Durations are in milliseconds. */
export interface UtteranceSegmenterOptions {
  /** The rate of the samples `push` receives. */
  readonly sampleRate: number
  /** Called once the onset of speech is confirmed: the barge-in signal. */
  readonly onSpeechStart?: () => void
  /** Called with each finished utterance, pre-roll included. */
  readonly onUtterance: (utterance: PcmAudio) => void
  /**
   * The pause that ends an utterance. Default 700, the window OpenClaw's Talk mode uses on macOS and
   * Android (`talk.silenceTimeoutMs`, https://docs.openclaw.ai/nodes/talk, read 2026-12-01).
   */
  readonly silenceMs?: number
  /** Speech shorter than this is dropped as a click or a cough. Default 250. */
  readonly minSpeechMs?: number
  /** An utterance is cut here even without a pause, so a stuck microphone cannot grow one forever. Default 120000. */
  readonly maxUtteranceMs?: number
  /** Audio kept from before the onset, so the first syllable is not clipped. Default 300. */
  readonly preRollMs?: number
  /** How far above the tracked noise floor a frame must be to count as speech. Default 15 dB. */
  readonly marginDb?: number
  /** The quietest level that may ever count as speech, in dBFS. Default -50. */
  readonly minSpeechDbfs?: number
}

/** Splits a stream of mono PCM into utterances with an energy voice-activity detector. */
export interface UtteranceSegmenter {
  /** Feeds samples at the segmenter's rate, in chunks of any length. */
  push(samples: Int16Array): void
  /** Ends the utterance in progress, if any, as if the speaker paused. */
  flush(): void
  /** Whether an utterance is in progress. */
  speaking(): boolean
}

const FRAME_MS = 20
/** Consecutive loud frames that confirm an onset (60 ms): one loud frame is a click. */
const ONSET_FRAMES = 3
/** How fast the noise floor follows quiet frames. */
const FLOOR_RATE = 0.05

function levelDbfs(frame: Int16Array): number {
  let sum = 0
  for (const sample of frame) sum += sample * sample
  const rms = Math.sqrt(sum / Math.max(1, frame.length)) / 32768
  return 20 * Math.log10(rms + 1e-10)
}

function concat(frames: readonly Int16Array[]): Int16Array {
  const out = new Int16Array(frames.reduce((total, frame) => total + frame.length, 0))
  let offset = 0
  for (const frame of frames) {
    out.set(frame, offset)
    offset += frame.length
  }
  return out
}

/**
 * Voice activity detection by level: a frame is speech when it is `marginDb` above a noise floor
 * that follows the quiet frames, and never below `minSpeechDbfs`. An utterance starts after three
 * loud frames in a row and ends after `silenceMs` of quiet. It runs on the server, so every capture
 * path (a browser, a desktop, a recorded file) gets the same end-of-utterance rule.
 */
export function createUtteranceSegmenter(options: UtteranceSegmenterOptions): UtteranceSegmenter {
  const sampleRate = requirePositive('sampleRate', options.sampleRate)
  const frameLength = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000))
  const framesOf = (ms: number): number => Math.max(1, Math.round(ms / FRAME_MS))
  const silenceFrames = framesOf(requirePositive('silenceMs', options.silenceMs ?? 700))
  const minSpeechFrames = framesOf(requirePositive('minSpeechMs', options.minSpeechMs ?? 250))
  const maxFrames = framesOf(requirePositive('maxUtteranceMs', options.maxUtteranceMs ?? 120_000))
  const preRollFrames = framesOf(options.preRollMs ?? 300)
  const marginDb = options.marginDb ?? 15
  const minSpeechDbfs = options.minSpeechDbfs ?? -50

  let pending = new Int16Array(0)
  let floor: number | undefined
  const preRoll: Int16Array[] = []
  let onset: Int16Array[] = []
  let utterance: Int16Array[] | undefined
  let loudFrames = 0
  let quietRun = 0

  const finish = (): void => {
    if (utterance === undefined) return
    const frames = utterance
    const spoken = loudFrames
    utterance = undefined
    loudFrames = 0
    quietRun = 0
    if (spoken < minSpeechFrames) return
    options.onUtterance({ samples: concat(frames), sampleRate })
  }

  const frame = (samples: Int16Array): void => {
    const level = levelDbfs(samples)
    floor ??= level
    const loud = level > Math.max(floor + marginDb, minSpeechDbfs)
    if (utterance !== undefined) {
      utterance.push(samples)
      if (loud) {
        loudFrames++
        quietRun = 0
      } else quietRun++
      if (quietRun >= silenceFrames || utterance.length >= maxFrames) finish()
      return
    }
    if (!loud) {
      floor += (level - floor) * FLOOR_RATE
      preRoll.push(...onset, samples)
      onset = []
      while (preRoll.length > preRollFrames) preRoll.shift()
      return
    }
    onset.push(samples)
    if (onset.length < ONSET_FRAMES) return
    utterance = [...preRoll, ...onset]
    loudFrames = onset.length
    preRoll.length = 0
    onset = []
    options.onSpeechStart?.()
  }

  return {
    push(samples) {
      const merged = new Int16Array(pending.length + samples.length)
      merged.set(pending)
      merged.set(samples, pending.length)
      let offset = 0
      for (; offset + frameLength <= merged.length; offset += frameLength) {
        frame(merged.slice(offset, offset + frameLength))
      }
      pending = merged.slice(offset)
    },
    flush: finish,
    speaking: () => utterance !== undefined,
  }
}
