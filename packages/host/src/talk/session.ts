import { createRealtimeSession, type RealtimeTalkSessionOptions } from './realtime-session.js'
import { requirePositive, type TalkError, type TalkErrorCode } from './talk-error.js'
import { talkFailure } from './talk-failure.js'
import { matchWakeWord } from './wake-word.js'
import type { PcmAudio } from './wav.js'

/** Encoded speech to play back. */
export interface TalkSpeech {
  readonly audio: Uint8Array
  /** Such as `audio/mpeg` or `audio/wav`. */
  readonly mediaType: string
}

/** What a talk session reports while it runs. Every event is safe to send to the client. */
export type TalkEvent =
  /** The capture side heard the onset of speech: a client stops any playback (barge-in). */
  | { readonly type: 'speech_start' }
  /** A finished utterance's transcript; `accepted` is false when the wake-word gate dropped it. */
  | {
      readonly type: 'transcript'
      readonly text: string
      readonly accepted: boolean
      readonly wakeWord?: string
    }
  | { readonly type: 'reply'; readonly text: string }
  /** Speech to play. With `continues` it is the next piece of the answer already playing. */
  | {
      readonly type: 'speech'
      readonly audio: Uint8Array
      readonly mediaType: string
      readonly continues?: true
    }
  /** The reply in flight was abandoned because the speaker started talking again. */
  | { readonly type: 'interrupted' }
  /**
   * The awake window ran out with no utterance being handled: the next one needs the wake word.
   * Sent only by a session with wake words; an on-device wake gate stops streaming on it.
   */
  | { readonly type: 'asleep' }
  /** A step failed; the full error went to `onError`, this event names only its code. */
  | { readonly type: 'error'; readonly code: TalkErrorCode; readonly message: string }

/** How one utterance ended. */
export type TalkOutcome = 'ignored' | 'empty' | 'replied' | 'interrupted' | 'failed'

export interface TalkSessionOptions {
  /** Speech-to-text of one utterance. */
  readonly transcribe: (utterance: PcmAudio, signal: AbortSignal) => Promise<string>
  /** The agent turn: the user's words in, the answer's text out. */
  readonly respond: (text: string, signal: AbortSignal) => Promise<string>
  /** Text-to-speech of the answer. */
  readonly speak: (text: string, signal: AbortSignal) => Promise<TalkSpeech>
  /**
   * When given, an idle session answers only an utterance that starts with one of these
   * ({@link matchWakeWord}); the words after the wake word are the request.
   */
  readonly wakeWords?: readonly string[]
  /** How long the session stays awake after a wake word or a reply. Default 30000 ms. */
  readonly awakeMs?: number
  /**
   * Speech that starts while a reply is being prepared or spoken abandons that reply (barge-in).
   * Default true, as OpenClaw's `talk.interruptOnSpeech`.
   */
  readonly interruptOnSpeech?: boolean
  readonly onEvent?: (event: TalkEvent) => void
  /** Told of every failure with its cause, for the server's log. */
  readonly onError?: (error: TalkError) => void
  readonly now?: () => number
}

export interface TalkSession {
  /** Handles one finished utterance. Utterances are handled one at a time, in order. */
  hear(utterance: PcmAudio): Promise<TalkOutcome>
  /** The capture side heard speech begin: emits `speech_start` and, when enabled, interrupts the reply in flight. */
  speechStarted(): void
  /** Abandons the reply in flight and refuses further utterances. */
  close(): void
}

/**
 * Continuous talk mode: each utterance the capture side segments is transcribed, gated by the wake
 * word while the session sleeps, answered by an agent turn and spoken back, with no send between
 * turns. Transcription, the turn and speech are injected, so the session runs the same for a
 * browser microphone, a desktop node or a recorded file.
 *
 * With `realtime` one voice model hears, answers and speaks instead of the three steps
 * ({@link RealtimeTalkSessionOptions}).
 */
export function createTalkSession(
  options: TalkSessionOptions | RealtimeTalkSessionOptions,
): TalkSession {
  return 'realtime' in options ? createRealtimeSession(options) : createCascadeSession(options)
}

// eslint-disable-next-line max-lines-per-function -- one closure over the turn in flight
function createCascadeSession(options: TalkSessionOptions): TalkSession {
  const now = options.now ?? Date.now
  const awakeMs = requirePositive('awakeMs', options.awakeMs ?? 30_000)
  const wakeWords = options.wakeWords?.filter((word) => word.trim() !== '') ?? []
  const interruptOnSpeech = options.interruptOnSpeech ?? true
  const emit = (event: TalkEvent): void => options.onEvent?.(event)
  let awakeUntil = 0
  let replying: AbortController | undefined
  let closed = false
  let queue: Promise<unknown> = Promise.resolve()
  let handling = 0
  let sleepTimer: ReturnType<typeof setTimeout> | undefined
  let asleepSent = true

  /** Sends `asleep` once the awake window is over and nothing is being handled. */
  const watchSleep = (): void => {
    if (wakeWords.length === 0 || closed) return
    clearTimeout(sleepTimer)
    sleepTimer = undefined
    if (handling > 0 || asleepSent) return
    const left = awakeUntil - now()
    if (left > 0) {
      sleepTimer = setTimeout(watchSleep, left)
      sleepTimer.unref()
      return
    }
    asleepSent = true
    emit({ type: 'asleep' })
  }
  const wake = (): void => {
    awakeUntil = now() + awakeMs
    asleepSent = false
  }

  const fail = (code: TalkErrorCode, step: string, cause: unknown): TalkOutcome => {
    const failure = talkFailure(code, step, cause)
    options.onError?.(failure.error)
    emit(failure.event)
    return 'failed'
  }

  async function handle(utterance: PcmAudio): Promise<TalkOutcome> {
    if (closed) return 'ignored'
    let transcript: string
    try {
      transcript = (await options.transcribe(utterance, AbortSignal.timeout(60_000))).trim()
    } catch (cause) {
      return fail('transcription_failed', 'transcription', cause)
    }
    let request = transcript
    let wakeWord: string | undefined
    if (wakeWords.length > 0 && now() >= awakeUntil) {
      const match = matchWakeWord(transcript, wakeWords)
      if (match === undefined) {
        emit({ type: 'transcript', text: transcript, accepted: false })
        return 'ignored'
      }
      request = match.command
      wakeWord = match.wakeWord
    }
    emit({
      type: 'transcript',
      text: transcript,
      accepted: true,
      ...(wakeWord === undefined ? {} : { wakeWord }),
    })
    wake()
    if (request === '') return 'empty'

    const controller = new AbortController()
    replying = controller
    try {
      return await reply(request, controller.signal)
    } finally {
      if (replying === controller) replying = undefined
    }
  }

  /** The turn and its speech; a barge-in aborts `signal`, and the outcome is then `interrupted`. */
  async function reply(request: string, signal: AbortSignal): Promise<TalkOutcome> {
    // A function, not the property: the abort happens while this awaits.
    const interrupted = (): boolean => signal.aborted
    let answer: string
    try {
      answer = (await options.respond(request, signal)).trim()
    } catch (cause) {
      return interrupted() ? 'interrupted' : fail('reply_failed', 'the agent turn', cause)
    }
    if (interrupted()) return 'interrupted'
    emit({ type: 'reply', text: answer })
    if (answer === '') return 'replied'
    let speech: TalkSpeech
    try {
      speech = await options.speak(answer, signal)
    } catch (cause) {
      return interrupted() ? 'interrupted' : fail('speech_failed', 'speech synthesis', cause)
    }
    if (interrupted()) return 'interrupted'
    emit({ type: 'speech', audio: speech.audio, mediaType: speech.mediaType })
    wake()
    return 'replied'
  }

  const interrupt = (): void => {
    if (replying === undefined || replying.signal.aborted) return
    replying.abort(new Error('talk: interrupted by new speech'))
    emit({ type: 'interrupted' })
  }

  return {
    hear(utterance) {
      handling++
      const next = queue
        .then(() => handle(utterance))
        .finally(() => {
          handling--
          watchSleep()
        })
      // The queue only orders utterances; each caller still receives its own outcome or rejection.
      queue = next.catch(() => undefined)
      return next
    },
    speechStarted() {
      if (closed) return
      emit({ type: 'speech_start' })
      if (interruptOnSpeech) interrupt()
    },
    close() {
      closed = true
      clearTimeout(sleepTimer)
      replying?.abort(new Error('talk: session closed'))
    },
  }
}
