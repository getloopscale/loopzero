import { handleSttRequest, handleTtsRequest } from 'loopzero-plugin-voice'
import type { GatewayContext, GatewayHandler, InboundAudio, MessageEvent } from 'loopzero-gateway'
import { createDeepgramTranscriber } from 'loopzero-sdk-tools/voice'
import { fitSpeechText, parseSpeechPersonas, planSpeech, type SpeechAttemptPlan, type SpeechPersona, SpeechPlanError } from 'loopzero-host/chat-commands'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { answerTts, type SpeechAttempt, type SpeechPort, type SpeechSettings, type SpokenAudio, speechChatKey, ttsArgument, VOICE_DISCLOSURE } from './tts-command.js'

export { VOICE_DISCLOSURE } from './tts-command.js'
export type { SpeechSettings } from './tts-command.js'

export interface VoiceReplies {
  transcribe(audio: InboundAudio): Promise<string>
  /**
   * The synthesized speech, as `audio/mpeg` bytes: on `attempt`'s provider with its voice and model,
   * or on the first provider with its own when no attempt is given.
   */
  speak(text: string, attempt?: SpeechAttemptPlan): Promise<Uint8Array>
  /** The speech providers set up, in the order they are tried (`/tts provider`); absent: one unnamed. */
  readonly providers?: readonly string[]
}

/** Every speech provider of a spoken reply failed. Carries each provider's error name, never the text. */
export class SpeechProvidersError extends Error {
  constructor(readonly failures: readonly { readonly provider: string; readonly error: string }[]) {
    super(`every speech provider failed: ${failures.map((failure) => `${failure.provider} (${failure.error})`).join(', ')}`)
    this.name = 'SpeechProvidersError'
  }
}

/** The persona an owner chose is no longer among LOOPCLAW_TTS_PERSONAS. */
export class UnknownSpeechPersonaError extends Error {
  constructor(readonly persona: string) {
    super(`the speech persona "${persona}" is not in LOOPCLAW_TTS_PERSONAS; choose another with /tts persona`)
    this.name = 'UnknownSpeechPersonaError'
  }
}


/**
 * Speak `text` the way the `/tts` preferences say (OC-105): fitted to the limit (summarized by a
 * model, or cut), then tried on each provider of the plan in turn, the chosen provider and the
 * persona's first ({@link planSpeech}). Without `speech`, the text is spoken as it is on the first
 * provider. Every provider failing is a {@link SpeechProvidersError}.
 */
async function speakWith(voice: VoiceReplies, speech: SpeechSettings | undefined, event: MessageEvent, text: string): Promise<SpokenAudio> {
  if (speech === undefined) return { audio: await voice.speak(text), provider: voice.providers?.[0] }
  const preferences = speech.replies.preferences()
  const fitted = await fitSpeechText(text, {
    limit: preferences.limit,
    summarize: preferences.summarize,
    ...(speech.summarize === undefined ? {} : { summarizer: (prompt: string) => speech.summarize!(event, prompt) }),
  })
  const how = fitted.fitted === 'as_is' ? {} : { fitted: fitted.fitted === 'summarized' ? 'summarized' : `cut (${fitted.reason})` }
  if (voice.providers === undefined) return { audio: await voice.speak(fitted.text), provider: undefined, ...how }
  const persona = preferences.persona === undefined ? undefined : (speech.personas ?? []).find((entry) => entry.id === preferences.persona)
  if (preferences.persona !== undefined && persona === undefined) throw new UnknownSpeechPersonaError(preferences.persona)
  const plan = planSpeech({
    providers: voice.providers,
    ...(preferences.provider === undefined ? {} : { preferred: preferences.provider }),
    ...(persona === undefined ? {} : { persona }),
  })
  const failures: { provider: string; error: string }[] = []
  for (const attempt of plan) {
    try {
      return { audio: await voice.speak(fitted.text, attempt), provider: attempt.provider, ...how }
    } catch (error) {
      // The next provider is tried; every failure is reported together if none speaks it.
      failures.push({ provider: attempt.provider, error: error instanceof Error ? error.name : 'unknown error' })
    }
  }
  throw new SpeechProvidersError(failures)
}

const TIMEOUT_MS = 60_000
const MAX_AUDIO_BYTES = 20 * 1024 * 1024
const SPEECH_MEDIA_TYPE = 'audio/mpeg'
export const VOICE_FAILED = 'I could not process that voice note. Please send text instead.'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** A chat command is answered in text even where every answer is spoken. */
const isCommand = (text: string): boolean => text.trim().startsWith('/')

/** Marks a context whose replies are spoken, so the reply handler sends them whole, never streamed. */
const SPOKEN_CONTEXT = Symbol('loopclaw.spokenContext')

/** Whether `ctx` speaks its replies: a streamed reply would reach the person as text instead. */
export function isSpokenContext(ctx: GatewayContext): boolean {
  return (ctx as GatewayContext & { [SPOKEN_CONTEXT]?: true })[SPOKEN_CONTEXT] === true
}

/**
 * `ctx` with every reply spoken: the text becomes one audio attachment captioned
 * {@link VOICE_DISCLOSURE}, and falls back to the text when speech or the upload fails. How each
 * went is recorded for `/tts status`.
 */
function spokenContext(
  event: MessageEvent,
  ctx: GatewayContext,
  voice: VoiceReplies,
  speech: SpeechSettings | undefined,
  attempts: Map<string, SpeechAttempt>,
): GatewayContext {
  const key = speechChatKey(event)
  const spoken: GatewayContext & { [SPOKEN_CONTEXT]: true } = {
    [SPOKEN_CONTEXT]: true,
    event,
    // Only `reply` is spoken; the reply handler sees the mark and does not stream (`isSpokenContext`).
    stream: (opts) => ctx.stream(opts),
    reply: async (answer, opts) => {
      let reason: string
      try {
        const spoken = await speakWith(voice, speech, event, answer)
        const sent = await ctx.reply(VOICE_DISCLOSURE, { attachments: [{ kind: 'audio', mediaType: SPEECH_MEDIA_TYPE, data: spoken.audio, filename: 'reply.mp3' }] })
        if (sent.ok) {
          attempts.set(key, {
            at: new Date(),
            outcome: 'spoken',
            ...(spoken.provider === undefined ? {} : { provider: spoken.provider }),
            ...(spoken.fitted === undefined ? {} : { fitted: spoken.fitted }),
          })
          return sent
        }
        reason = `the platform refused the audio: ${sent.error?.code ?? 'unknown'}`
      } catch (error) {
        // The text still reaches the person; what failed is kept for `/tts status`, never the text.
        reason = `speech failed: ${error instanceof Error ? error.name : 'unknown error'}`
      }
      attempts.set(key, { at: new Date(), outcome: 'text', reason })
      // Do not retry an audio upload: the platform may have accepted it before a timeout.
      return ctx.reply(answer, opts)
    },
  }
  return spoken
}

/**
 * Runs inside the gateway handler, after owner and group authorization. A voice note is
 * transcribed and answered; with `speech`, its `/tts` settings decide which answers are spoken
 * (by default only those to voice notes) and `/tts` is answered here. Without `speech`, every
 * answer to a voice note is spoken and `/tts` is an ordinary message.
 */
export function withVoiceReplies(handler: GatewayHandler, voice: VoiceReplies | undefined, speech?: SpeechSettings): GatewayHandler {
  const attempts = new Map<string, SpeechAttempt>()
  const port: SpeechPort = {
    speak: voice === undefined ? undefined : (text, event) => speakWith(voice, speech, event, text),
    lastAttempt: (key) => attempts.get(key),
    record: (key, attempt) => {
      attempts.set(key, attempt)
    },
    providers: voice?.providers ?? [],
  }
  return async (event, ctx) => {
    const audio = event.audio
    const key = speechChatKey(event)
    if (audio === undefined) {
      const arg = speech === undefined ? undefined : ttsArgument(event.text)
      if (arg !== undefined) return answerTts(speech!, port, event, ctx, arg)
      const spoken = voice !== undefined && speech?.replies.speaks(key, { inboundAudio: false }) === true && !isCommand(event.text)
      return handler(event, spoken ? spokenContext(event, ctx, voice, speech, attempts) : ctx)
    }
    let text: string
    try {
      if (voice === undefined) throw new Error('voice disabled')
      text = (await voice.transcribe(audio)).trim()
      if (text === '') throw new Error('empty transcription')
    } catch {
      await ctx.reply(VOICE_FAILED)
      return
    }
    const transcribed = { ...event, text }
    const spoken = speech === undefined || speech.replies.speaks(key, { inboundAudio: true })
    await handler(transcribed, spoken ? spokenContext(transcribed, ctx, voice, speech, attempts) : { ...ctx, event: transcribed })
  }
}

/** Read a bounded stream even when the server omits or lies about Content-Length. */
async function bytes(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || response.body === null) throw new Error('audio request failed')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > MAX_AUDIO_BYTES) throw new Error('audio too large')
      chunks.push(next.value)
    }
  } finally {
    await reader.cancel()
  }
  if (size === 0) throw new Error('empty audio')
  const output = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

const DEFAULT_OPENAI_SPEECH = { model: 'gpt-4o-mini-tts', voice: 'alloy' } as const
/** OpenRouter's speech model and voice by default: the ones Talk mode speaks with. */
const DEFAULT_OPENROUTER_SPEECH = { model: 'hexgrad/kokoro-82m', voice: 'af_heart' } as const
const OPENROUTER_SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech'
const MAX_SPEECH_CHARACTERS = 4096

/** The OpenAI voices `loopzero-plugin-voice` accepts. */
const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'] as const
const isOpenAiVoice = (voice: string): voice is (typeof OPENAI_VOICES)[number] => (OPENAI_VOICES as readonly string[]).includes(voice)

/** The voice of an OpenAI request was not one OpenAI speaks with. */
export class UnsupportedSpeechVoiceError extends Error {
  constructor(readonly provider: string, readonly voice: string) {
    super(`${provider} has no voice "${voice}"`)
    this.name = 'UnsupportedSpeechVoiceError'
  }
}

/** A speech provider answered with a failure. Carries the status, never the text or the key. */
export class SpeechRequestError extends Error {
  constructor(readonly provider: string, readonly status: number) {
    super(`${provider} speech failed: HTTP ${String(status)}`)
    this.name = 'SpeechRequestError'
  }
}

function openRouterSpeechOn(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = (env.LOOPCLAW_TTS_OPENROUTER ?? '').trim()
  if (value === '' || value === 'off') return false
  if (value !== 'on') throw new LoopClawConfigError('LOOPCLAW_TTS_OPENROUTER must be on or off', { variable: 'LOOPCLAW_TTS_OPENROUTER' })
  if ((env.OPENROUTER_API_KEY ?? '').trim() === '') {
    throw new LoopClawConfigError('LOOPCLAW_TTS_OPENROUTER=on needs OPENROUTER_API_KEY', { variable: 'OPENROUTER_API_KEY' })
  }
  return true
}

/**
 * Voice replies from the environment, or `undefined` while none is set up. They answer a voice note
 * from any platform whose adapter reads one (H-2). Speech runs on each provider set up, in
 * `SPEECH_PROVIDERS` order: `openai` with `LOOPCLAW_VOICE_OPENAI_API_KEY`, and `openrouter` with
 * `LOOPCLAW_TTS_OPENROUTER=on` over `OPENROUTER_API_KEY` (an OpenAI-compatible `/audio/speech`).
 * Voice notes are transcribed by OpenAI, then by Deepgram with `LOOPCLAW_VOICE_DEEPGRAM_API_KEY`
 * (OC-103): the first that answers wins. Without either key a note is answered with
 * {@link VOICE_FAILED}. Deepgram transcribes only, so with its key alone the answers stay text.
 * The chat model remains LOOPCLAW_MODEL.
 */
export function configuredVoiceReplies(
  env: Readonly<Record<string, string | undefined>>,
  request: typeof fetch = fetch,
): VoiceReplies | undefined {
  const key = env.LOOPCLAW_VOICE_OPENAI_API_KEY?.trim()
  // On every platform: an adapter that reads voice notes hands them over as `event.audio`, and one
  // that refuses an audio reply gets the text instead (`spokenContext`).
  const openRouter = openRouterSpeechOn(env)
  const deepgramKey = deepgramKeyOf(env)
  if (!key && !openRouter && deepgramKey === undefined) return undefined
  const providers = [...(key ? ['openai'] : []), ...(openRouter ? ['openrouter'] : [])]
  const call = (url: string | URL, init?: RequestInit): Promise<Response> => request(url, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const deepgram = deepgramKey === undefined
    ? undefined
    : createDeepgramTranscriber({ apiKey: deepgramKey, fetchImpl: call, timeoutMs: TIMEOUT_MS, maxAudioBytes: MAX_AUDIO_BYTES })
  const transcribeDeepgram = deepgram === undefined
    ? undefined
    : async (buffer: Uint8Array, mediaType: string): Promise<string> => (await deepgram({ data: buffer, mediaType })).text
  const speakOpenAi = async (apiKey: string, text: string, attempt: SpeechAttemptPlan | undefined): Promise<Uint8Array> => {
    const voice = attempt?.voice ?? DEFAULT_OPENAI_SPEECH.voice
    if (!isOpenAiVoice(voice)) throw new UnsupportedSpeechVoiceError('openai', voice)
    const model = attempt?.model ?? DEFAULT_OPENAI_SPEECH.model
    return bytes(await handleTtsRequest(
      { text, voice },
      { provider: 'openai', apiKey, model, voice, endpoint: '/' },
      { fetchImpl: call, timeoutMs: TIMEOUT_MS },
    ))
  }
  /**
   * OpenRouter's OpenAI-compatible speech, the call Talk mode makes (`createTalkBackends`). The
   * framework home of this call, `loopzero-sdk-tools/voice`, is not exported by the installed
   * release yet; this goes once one that does is installed.
   */
  const speakOpenRouter = async (text: string, attempt: SpeechAttemptPlan | undefined): Promise<Uint8Array> => {
    const response = await call(OPENROUTER_SPEECH_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${(env.OPENROUTER_API_KEY ?? '').trim()}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: attempt?.model ?? DEFAULT_OPENROUTER_SPEECH.model,
        input: text,
        voice: attempt?.voice ?? DEFAULT_OPENROUTER_SPEECH.voice,
        response_format: 'mp3',
      }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new SpeechRequestError('openrouter', response.status)
    }
    return bytes(response)
  }
  return {
    providers,
    async transcribe(audio) {
      if (!key && deepgramKey === undefined) {
        throw new Error('voice notes need LOOPCLAW_VOICE_OPENAI_API_KEY or LOOPCLAW_VOICE_DEEPGRAM_API_KEY to be transcribed')
      }
      if (audio.size !== undefined && audio.size > MAX_AUDIO_BYTES) throw new Error('audio too large')
      const buffer = await audio.read()
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_AUDIO_BYTES) throw new Error('invalid audio size')
      if (!key) return transcribeDeepgram!(buffer, audio.mediaType)
      try {
        return await transcribeOpenAi(key, buffer, audio.mediaType)
      } catch (error) {
        // The second provider takes the note; with none, OpenAI's failure stands.
        if (transcribeDeepgram === undefined) throw error
        return transcribeDeepgram(buffer, audio.mediaType)
      }
    },
    async speak(text, attempt) {
      if (text.length > MAX_SPEECH_CHARACTERS) throw new Error('answer too long for speech')
      const provider = attempt?.provider ?? providers[0]
      if (provider === 'openai' && key) return speakOpenAi(key, text, attempt)
      if (provider === 'openrouter' && openRouter) return speakOpenRouter(text, attempt)
      throw new Error(`no speech provider "${provider ?? 'none'}" is set up`)
    },
  }
  async function transcribeOpenAi(key: string, buffer: Uint8Array, mediaType: string): Promise<string> {
    const response = await handleSttRequest(
      { audio: { buffer, mimeType: mediaType, filename: 'voice.ogg' } },
      { provider: 'openai', apiKey: key, model: 'gpt-4o-mini-transcribe', endpoint: '/' },
      { fetchImpl: call, timeoutMs: TIMEOUT_MS },
    )
    if (!response.ok) throw new Error('voice request failed')
    const result: unknown = await response.json()
    if (!record(result) || typeof result.transcript !== 'string') throw new Error('invalid transcription')
    return result.transcript
  }
}

/** `LOOPCLAW_VOICE_DEEPGRAM_API_KEY`, trimmed, or `undefined` while it is unset or empty. */
function deepgramKeyOf(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const value = (env.LOOPCLAW_VOICE_DEEPGRAM_API_KEY ?? '').trim()
  return value === '' ? undefined : value
}

/** The audio keys of voice notes, for the output and reply masks. */
export function voiceSecrets(env: Readonly<Record<string, string | undefined>>): string[] {
  return [env.LOOPCLAW_VOICE_OPENAI_API_KEY?.trim() ?? '', deepgramKeyOf(env) ?? ''].filter((value) => value !== '')
}

/**
 * The speech personas of `LOOPCLAW_TTS_PERSONAS` (JSON: persona id to persona, OpenClaw's shape),
 * none while it is unset. Read at start, so a malformed value refuses the start.
 */
export function readSpeechPersonas(env: Readonly<Record<string, string | undefined>>): readonly SpeechPersona[] {
  const raw = (env.LOOPCLAW_TTS_PERSONAS ?? '').trim()
  if (raw === '') return []
  try {
    return parseSpeechPersonas(raw, 'LOOPCLAW_TTS_PERSONAS')
  } catch (error) {
    if (!(error instanceof SpeechPlanError)) throw error
    throw new LoopClawConfigError(error.message, { variable: 'LOOPCLAW_TTS_PERSONAS' })
  }
}
