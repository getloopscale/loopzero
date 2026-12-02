/**
 * Whether the wake gate passes audio to the server: `listening` keeps it on the device, `streaming`
 * sends it.
 */
export type WakeGateState = 'listening' | 'streaming'

export interface WakeGateOptions {
  /** The rate of the samples pushed. */
  readonly sampleRate: number
  /**
   * How much audio from before a detection is sent with it, so the server hears the wake phrase
   * too and can check it again. At most 8000 ms, which keeps the pre-roll inside one audio post.
   */
  readonly preRollMs: number
  /** Where audio goes once the gate is open. Never called while it listens. */
  readonly send: (samples: Int16Array) => void
  readonly onStateChange?: (state: WakeGateState) => void
}

export interface WakeGate {
  readonly state: WakeGateState
  /** Audio from the microphone: kept in the pre-roll while listening, sent while streaming. */
  push(samples: Int16Array): void
  /** The wake phrase was heard: sends the pre-roll, then streams. A no-op while streaming. */
  open(): void
  /** Back to listening: nothing more is sent, and the audio heard so far is forgotten. */
  close(): void
}

/** The longest pre-roll: 8 s, which at 16 kHz still fits the routes' default post limit. */
export const MAX_PRE_ROLL_MS = 8000

/**
 * The privacy gate of talk mode with an on-device wake phrase. Until `open` is called, every
 * sample stays in a ring buffer of `preRollMs` and nothing reaches `send`; so nothing is sent
 * without a local detection, and at most `preRollMs` of audio from before it.
 */
export function createWakeGate(options: WakeGateOptions): WakeGate {
  if (!Number.isInteger(options.sampleRate) || options.sampleRate <= 0) {
    throw new RangeError(`sampleRate must be a positive integer, got ${String(options.sampleRate)}`)
  }
  if (
    !Number.isFinite(options.preRollMs) ||
    options.preRollMs <= 0 ||
    options.preRollMs > MAX_PRE_ROLL_MS
  ) {
    throw new RangeError(
      `preRollMs must be above 0 and at most ${MAX_PRE_ROLL_MS}, got ${String(options.preRollMs)}`,
    )
  }
  const capacity = Math.max(1, Math.round((options.sampleRate * options.preRollMs) / 1000))
  const ring = new Int16Array(capacity)
  let written = 0
  let state: WakeGateState = 'listening'

  const remember = (samples: Int16Array): void => {
    // Only the newest `capacity` samples can matter.
    const tail = samples.length > capacity ? samples.subarray(samples.length - capacity) : samples
    const start = written % capacity
    const first = Math.min(tail.length, capacity - start)
    ring.set(tail.subarray(0, first), start)
    ring.set(tail.subarray(first), 0)
    written += samples.length
  }

  const preRoll = (): Int16Array => {
    const held = Math.min(written, capacity)
    const out = new Int16Array(held)
    const start = (written - held) % capacity
    const first = Math.min(held, capacity - start)
    out.set(ring.subarray(start, start + first), 0)
    out.set(ring.subarray(0, held - first), first)
    return out
  }

  const become = (next: WakeGateState): void => {
    state = next
    options.onStateChange?.(next)
  }

  return {
    get state() {
      return state
    },
    push(samples) {
      if (state === 'streaming') options.send(samples)
      else remember(samples)
    },
    open() {
      if (state === 'streaming') return
      const held = preRoll()
      written = 0
      become('streaming')
      if (held.length > 0) options.send(held)
    },
    close() {
      if (state === 'listening') return
      written = 0
      become('listening')
    },
  }
}
