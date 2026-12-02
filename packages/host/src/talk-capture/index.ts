/**
 * `loopzero-host/talk-capture`: the browser side of `loopzero-host/talk`'s routes. It captures the
 * microphone, streams it to the server as 16-bit PCM, reads the session's events and plays the
 * spoken answers, stopping playback the moment the server hears new speech (barge-in).
 *
 * Browser-only: it touches `navigator.mediaDevices`, Web Audio and `fetch`, and nothing of Node.
 * Voice-activity detection and the end of an utterance are decided on the server, so every capture
 * path segments speech the same way.
 *
 * With `wake`, a {@link WakeDetector} (`loopzero-host/talk-wake`) listens on the device and a
 * {@link createWakeGate} keeps every sample here until it hears the wake phrase: nothing is sent
 * without a local detection, and at most `preRollMs` of audio from before it. The gate closes
 * again when the server reports `asleep` or drops a transcript without the wake phrase.
 */

import { CAPTURE_PROCESSOR_NAME, CAPTURE_WORKLET_FILE } from '../talk/capture-worklet.js'
import type { TalkWireEvent } from '../talk/routes.js'
import { createWakeGate, type WakeGateState } from './wake-gate.js'

export type { TalkWireEvent } from '../talk/routes.js'
export {
  createWakeGate,
  MAX_PRE_ROLL_MS,
  type WakeGate,
  type WakeGateOptions,
  type WakeGateState,
} from './wake-gate.js'

/** Hears a wake phrase on the device, such as `loopzero-host/talk-wake`'s keyword spotter. */
export interface WakeDetector {
  /** Microphone samples, at `sampleRate`. */
  push(samples: Int16Array, sampleRate: number): void
  /** Who is told when a wake phrase is heard, with the wake word. */
  listen(onDetected: (wakeWord: string) => void): void
  /** Forgets the audio heard so far. */
  reset(): void
  close(): void
}

export interface TalkWakeOptions {
  readonly detector: WakeDetector
  /** Audio from before the detection sent with it, so the server can check the phrase. Default 2000 ms. */
  readonly preRollMs?: number
  /** `listening` while audio stays on the device, `streaming` while it is sent. */
  readonly onStateChange?: (state: WakeGateState, wakeWord?: string) => void
}

export interface TalkCaptureOptions {
  /** Where the talk routes live, such as `/webchat/talk`. */
  readonly basePath: string
  /** The conversation the audio belongs to. */
  readonly chatId: string
  /** Sent with every request, such as `Authorization`. A same-origin cookie is sent by itself. */
  readonly headers?: Readonly<Record<string, string>>
  /** The rate the audio is resampled to before it is sent. Default 16000. */
  readonly sampleRate?: number
  /** How much audio each post carries. Default 250 ms. */
  readonly chunkMs?: number
  /** Every event the session sends, after playback handled it. */
  readonly onEvent?: (event: TalkWireEvent) => void
  /** A failure that stopped the capture: the microphone, a refused post, a broken event stream. */
  readonly onError?: (error: TalkCaptureError) => void
  /** On-device wake detection: nothing is streamed until the detector hears the wake phrase. */
  readonly wake?: TalkWakeOptions
}

export interface TalkCapture {
  /** Ends the utterance in progress, releases the microphone and closes the event stream. Idempotent. */
  stop(): Promise<void>
}

/** A browser-side talk failure. `code` is stable. */
export class TalkCaptureError extends Error {
  readonly code:
    | 'microphone_unavailable'
    | 'audio_post_failed'
    | 'event_stream_failed'
    | 'playback_failed'
    | 'wake_failed'

  constructor(code: TalkCaptureError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'TalkCaptureError'
    this.code = code
  }
}

/** Averages each output sample over the input samples it covers, then scales to 16-bit. */
function resampleToInt16(input: Float32Array, fromRate: number, toRate: number): Int16Array {
  const ratio = fromRate / toRate
  const length = Math.floor(input.length / ratio)
  const out = new Int16Array(length)
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j] ?? 0
    const value = Math.max(-1, Math.min(1, sum / (end - start)))
    out[i] = value < 0 ? value * 0x8000 : value * 0x7fff
  }
  return out
}

function base64Bytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Reads a server-sent event stream and hands each `data:` payload, parsed, to `onEvent`. */
async function readEvents(
  response: Response,
  onEvent: (event: TalkWireEvent) => void,
): Promise<void> {
  if (response.body === null) return
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    buffered += value
    let boundary = buffered.indexOf('\n\n')
    while (boundary !== -1) {
      const block = buffered.slice(0, boundary)
      buffered = buffered.slice(boundary + 2)
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n')
      if (data !== '') onEvent(JSON.parse(data) as TalkWireEvent)
      boundary = buffered.indexOf('\n\n')
    }
  }
}

async function openMicrophone(): Promise<MediaStream> {
  // `navigator.mediaDevices` is missing outside a secure context, whatever the DOM types say.
  const page = globalThis.navigator as Partial<Navigator> | undefined
  const devices = page?.mediaDevices
  if (devices === undefined) {
    throw new TalkCaptureError(
      'microphone_unavailable',
      'talk mode needs getUserMedia, which a page has only in a secure context (HTTPS or localhost)',
    )
  }
  try {
    return await devices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : String(cause)
    throw new TalkCaptureError(
      'microphone_unavailable',
      `the microphone is unavailable (${name})`,
      {
        cause,
      },
    )
  }
}

/** Plays one answer at a time through the context; `stop` cuts it off (barge-in). */
function createPlayer(context: AudioContext): {
  play(audio: string): Promise<void>
  stop(): void
} {
  let playing: AudioBufferSourceNode | undefined
  const stop = (): void => {
    playing?.stop()
    playing = undefined
  }
  return {
    async play(audio) {
      const decoded = await context.decodeAudioData(base64Bytes(audio).buffer as ArrayBuffer)
      stop()
      const node = context.createBufferSource()
      node.buffer = decoded
      node.connect(context.destination)
      node.onended = () => {
        if (playing === node) playing = undefined
      }
      playing = node
      node.start()
    },
    stop,
  }
}

const asCaptureError = (
  error: unknown,
  code: TalkCaptureError['code'],
  message: string,
): TalkCaptureError =>
  error instanceof TalkCaptureError ? error : new TalkCaptureError(code, message, { cause: error })

/** Posts PCM chunks one at a time, so the server receives the audio in order. */
function createUploader(
  url: string,
  headers: Readonly<Record<string, string>>,
  onFailure: (error: TalkCaptureError) => void,
): { send(samples: Int16Array): void; drained(): Promise<void>; stop(): void } {
  let chain: Promise<void> = Promise.resolve()
  let stopped = false
  return {
    send(samples) {
      const body = new Uint8Array(samples.length * 2)
      const view = new DataView(body.buffer)
      samples.forEach((sample, i) => {
        view.setInt16(i * 2, sample, true)
      })
      chain = chain
        .then(async () => {
          if (stopped) return
          const response = await fetch(url, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/octet-stream' },
            body,
          })
          if (!response.ok) {
            throw new TalkCaptureError(
              'audio_post_failed',
              `the server refused the audio: HTTP ${response.status}`,
            )
          }
        })
        .catch((error: unknown) => {
          onFailure(asCaptureError(error, 'audio_post_failed', 'the audio could not be sent'))
        })
    },
    drained: () => chain,
    stop() {
      stopped = true
    },
  }
}

/**
 * Starts talk mode in the page: asks for the microphone, then streams it until `stop`. Rejects
 * with `microphone_unavailable` when the page has no microphone, the person refuses it, or the page
 * is not a secure context (HTTPS or localhost).
 */
export async function startTalkCapture(options: TalkCaptureOptions): Promise<TalkCapture> {
  const targetRate = options.sampleRate ?? 16_000
  const chunkSamples = Math.round((targetRate * (options.chunkMs ?? 250)) / 1000)
  const query = `chat=${encodeURIComponent(options.chatId)}`
  const headers = { ...options.headers }
  const stream = await openMicrophone()
  const context = new AudioContext()
  await context.audioWorklet.addModule(`${options.basePath}/${CAPTURE_WORKLET_FILE}`)
  const source = context.createMediaStreamSource(stream)
  const capture = new AudioWorkletNode(context, CAPTURE_PROCESSOR_NAME)
  const player = createPlayer(context)
  const events = new AbortController()
  let stopped = false
  let pending = new Int16Array(0)

  const fail = (error: TalkCaptureError): void => {
    if (stopped) return
    options.onError?.(error)
    void stop()
  }
  const uploader = createUploader(
    `${options.basePath}/audio?${query}&rate=${targetRate}`,
    headers,
    fail,
  )

  let wakeWord: string | undefined
  const gate =
    options.wake === undefined
      ? undefined
      : createWakeGate({
          sampleRate: targetRate,
          preRollMs: options.wake.preRollMs ?? 2000,
          send: (samples) => {
            uploader.send(samples)
          },
          onStateChange: (state) => options.wake?.onStateChange?.(state, wakeWord),
        })
  options.wake?.detector.listen((heard) => {
    if (stopped || gate?.state === 'streaming') return
    wakeWord = heard
    gate?.open()
  })
  /** Back to listening; the utterance in progress on the server is ended so none spans the gap. */
  const closeGate = (): void => {
    if (gate === undefined || gate.state === 'listening') return
    gate.close()
    options.wake?.detector.reset()
    uploader
      .drained()
      .then(() => fetch(`${options.basePath}/end?${query}`, { method: 'POST', headers }))
      .then((response) => {
        if (!response.ok) {
          throw new TalkCaptureError(
            'audio_post_failed',
            `the server refused the end of the utterance: HTTP ${response.status}`,
          )
        }
      })
      .catch((error: unknown) => {
        fail(
          asCaptureError(error, 'audio_post_failed', 'the end of the utterance could not be sent'),
        )
      })
  }

  const handleEvent = (event: TalkWireEvent): void => {
    if (event.type === 'asleep' || (event.type === 'transcript' && !event.accepted)) closeGate()
    if (event.type === 'speech_start') player.stop()
    if (event.type === 'speech') {
      player.play(event.audio).catch((cause: unknown) => {
        options.onError?.(
          new TalkCaptureError('playback_failed', 'the answer could not be played', { cause }),
        )
      })
    }
    options.onEvent?.(event)
  }

  capture.port.onmessage = (message: MessageEvent<Float32Array>) => {
    if (stopped) return
    const chunk = resampleToInt16(message.data, context.sampleRate, targetRate)
    const merged = new Int16Array(pending.length + chunk.length)
    merged.set(pending)
    merged.set(chunk, pending.length)
    let offset = 0
    for (; offset + chunkSamples <= merged.length; offset += chunkSamples) {
      const piece = merged.slice(offset, offset + chunkSamples)
      if (gate === undefined) uploader.send(piece)
      else {
        const listening = gate.state === 'listening'
        gate.push(piece)
        if (listening) options.wake?.detector.push(piece, targetRate)
      }
    }
    pending = merged.slice(offset)
  }
  source.connect(capture)
  if (context.state === 'suspended') await context.resume()

  fetch(`${options.basePath}/events?${query}`, { headers, signal: events.signal })
    .then(async (response) => {
      if (!response.ok) {
        throw new TalkCaptureError(
          'event_stream_failed',
          `the event stream was refused: HTTP ${response.status}`,
        )
      }
      await readEvents(response, handleEvent)
    })
    .catch((error: unknown) => {
      if (events.signal.aborted) return
      fail(asCaptureError(error, 'event_stream_failed', 'the event stream broke'))
    })

  async function stop(): Promise<void> {
    if (stopped) return
    stopped = true
    capture.port.onmessage = null
    source.disconnect()
    capture.disconnect()
    for (const track of stream.getTracks()) track.stop()
    options.wake?.detector.close()
    await uploader.drained()
    uploader.stop()
    try {
      await fetch(`${options.basePath}/end?${query}`, { method: 'POST', headers })
    } finally {
      events.abort()
      player.stop()
      await context.close()
    }
  }

  return { stop }
}
