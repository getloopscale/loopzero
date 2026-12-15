import type { TalkEvent, TalkOutcome, TalkSession } from './session.js'
import type { TalkError } from './talk-error.js'
import { talkFailure } from './talk-failure.js'
import { encodeWav, type PcmAudio } from './wav.js'

/** What a talk session needs to know of what a realtime voice reports. */
export type TalkRealtimeEvent =
  | { readonly type: 'input_transcript'; readonly text: string }
  | { readonly type: 'audio'; readonly audio: Uint8Array }
  | { readonly type: 'transcript'; readonly text: string }
  | { readonly type: 'response_done'; readonly status: string; readonly toolCalls: number }
  | { readonly type: 'error'; readonly error: Error }
  | { readonly type: 'closed'; readonly code: number; readonly reason: string }

/**
 * One connection to a model that hears and speaks. `createOpenAiRealtimeVoice` of
 * `loopzero-sdk-tools/voice` returns one; a session ignores the events it does not name here.
 */
export interface TalkRealtimeVoice {
  /** The rate of the PCM it takes and returns, in Hz. */
  readonly sampleRate: number
  connect(): Promise<void>
  send(audio: Uint8Array): void
  answer(): void
  interrupt(options?: { playedMs?: number }): void
  on(listener: (event: TalkRealtimeEvent | { readonly type: string }) => void): () => void
  close(): Promise<void>
}

/** A talk session over a realtime voice, in place of the transcribe, respond and speak steps. */
export interface RealtimeTalkSessionOptions {
  /**
   * Builds a voice, when the first utterance arrives and again after a connection dropped, which
   * starts the conversation over. The session decides when a turn ended, so the voice must take its
   * turns by hand (`turnDetection: 'manual'`). It writes `transcript` events only when the voice
   * transcribes its input.
   *
   * There is no wake word here: the model hears every utterance. Use on-device wake detection, or
   * the three steps, for a microphone that is always open.
   */
  readonly realtime: () => TalkRealtimeVoice
  /** Speech that starts while an answer is being spoken stops it (barge-in). Default true. */
  readonly interruptOnSpeech?: boolean
  readonly onEvent?: (event: TalkEvent) => void
  /** Told of every failure with its cause, for the server's log. */
  readonly onError?: (error: TalkError) => void
  readonly now?: () => number
}

/** How much audio one `speech` event carries: short enough to start early, long enough to decode. */
const PIECE_MS = 400

/** Mono 16-bit little-endian PCM at `rate`, by linear interpolation. */
function pcmAt(audio: PcmAudio, rate: number): Uint8Array {
  const { samples, sampleRate } = audio
  const length = Math.floor((samples.length * rate) / sampleRate)
  const out = new Uint8Array(length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < length; i++) {
    const position = (i * sampleRate) / rate
    const before = Math.floor(position)
    const from = samples[before] ?? 0
    const to = samples[before + 1] ?? from
    view.setInt16(i * 2, Math.round(from + (to - from) * (position - before)), true)
  }
  return out
}

function samplesOf(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const samples = new Int16Array(bytes.byteLength >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true)
  return samples
}

/** The audio of one answer: cuts it into `speech` events and knows how much was already heard. */
function createAnswerAudio(
  sampleRate: number,
  now: () => number,
  emit: (event: TalkEvent) => void,
): { push(bytes: Uint8Array): void; flush(): void; playedMs(): number | undefined } {
  const pieceBytes = Math.ceil((sampleRate * PIECE_MS) / 1000) * 2
  let pending: Uint8Array[] = []
  let pendingBytes = 0
  let sentMs = 0
  let startedAt: number | undefined
  const flush = (): void => {
    if (pendingBytes === 0) return
    const samples = samplesOf(Buffer.concat(pending))
    pending = []
    pendingBytes = 0
    const continues = startedAt !== undefined
    startedAt ??= now()
    sentMs += (samples.length / sampleRate) * 1000
    emit({
      type: 'speech',
      audio: encodeWav({ samples, sampleRate }),
      mediaType: 'audio/wav',
      ...(continues ? { continues } : {}),
    })
  }
  return {
    push(bytes) {
      pending.push(bytes)
      pendingBytes += bytes.byteLength
      if (pendingBytes >= pieceBytes) flush()
    },
    flush,
    playedMs() {
      if (startedAt === undefined) return undefined
      const elapsed = now() - startedAt
      return elapsed < sentMs ? elapsed : undefined
    },
  }
}

/** See {@link RealtimeTalkSessionOptions}. */
export function createRealtimeSession(options: RealtimeTalkSessionOptions): TalkSession {
  const now = options.now ?? Date.now
  const interruptOnSpeech = options.interruptOnSpeech ?? true
  const emit = (event: TalkEvent): void => options.onEvent?.(event)
  let voice: TalkRealtimeVoice | undefined
  let answer: ReturnType<typeof createAnswerAudio> | undefined
  let settle: ((outcome: TalkOutcome) => void) | undefined
  let cut = false
  let closed = false
  let queue: Promise<unknown> = Promise.resolve()

  const fail = (step: string, cause: unknown): TalkOutcome => {
    const failure = talkFailure('reply_failed', step, cause)
    options.onError?.(failure.error)
    emit(failure.event)
    return 'failed'
  }

  const handlers: {
    readonly [Type in TalkRealtimeEvent['type']]: (
      event: Extract<TalkRealtimeEvent, { type: Type }>,
    ) => void
  } = {
    input_transcript: ({ text }) => {
      emit({ type: 'transcript', text, accepted: true })
    },
    audio: ({ audio }) => {
      // What was already on its way when the speaker cut the answer is not played.
      if (!cut) answer?.push(audio)
    },
    transcript: ({ text }) => {
      emit({ type: 'reply', text })
    },
    response_done: ({ status, toolCalls }) => {
      if (!cut) answer?.flush()
      if (toolCalls > 0) return
      if (cut || status === 'cancelled') settle?.('interrupted')
      else settle?.(status === 'failed' ? 'failed' : 'replied')
    },
    error: ({ error }) => {
      fail('the realtime voice', error)
    },
    closed: ({ code, reason }) => {
      voice = undefined
      if (settle === undefined) return
      settle(fail('the realtime voice', new Error(`the connection closed: ${code} ${reason}`)))
    },
  }

  async function connected(): Promise<TalkRealtimeVoice> {
    if (voice !== undefined) return voice
    const opened = options.realtime()
    opened.on((event) => {
      // An event of a connection that was already replaced or closed changes nothing.
      if (closed || (voice !== undefined && voice !== opened)) return
      const handle = handlers[event.type as TalkRealtimeEvent['type']] as
        | ((event: { readonly type: string }) => void)
        | undefined
      handle?.(event)
    })
    await opened.connect()
    voice = opened
    return opened
  }

  async function handle(utterance: PcmAudio): Promise<TalkOutcome> {
    if (closed) return 'ignored'
    if (utterance.samples.length === 0) return 'empty'
    try {
      const open = await connected()
      const outcome = new Promise<TalkOutcome>((resolve) => {
        settle = resolve
      })
      cut = false
      answer = createAnswerAudio(open.sampleRate, now, emit)
      open.send(pcmAt(utterance, open.sampleRate))
      open.answer()
      return await outcome
    } catch (cause) {
      return fail('the realtime voice', cause)
    } finally {
      settle = undefined
    }
  }

  return {
    hear(utterance) {
      const next = queue.then(() => handle(utterance))
      // The queue only orders utterances; each caller still receives its own outcome or rejection.
      queue = next.catch(() => undefined)
      return next
    },
    speechStarted() {
      if (closed) return
      emit({ type: 'speech_start' })
      const playedMs = answer?.playedMs()
      if (!interruptOnSpeech || cut || playedMs === undefined) return
      cut = true
      voice?.interrupt({ playedMs })
      emit({ type: 'interrupted' })
    },
    close() {
      closed = true
      settle?.('interrupted')
      voice?.close().catch((cause: unknown) => {
        options.onError?.(talkFailure('reply_failed', 'closing the voice', cause).error)
      })
    },
  }
}
