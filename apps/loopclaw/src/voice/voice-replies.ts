import { handleSttRequest, handleTtsRequest } from 'loopzero-plugin-voice'
import type { GatewayContext, GatewayHandler, InboundAudio, MessageEvent } from 'loopzero-gateway'

import { answerTts, type SpeechAttempt, type SpeechSettings, speechChatKey, ttsArgument, VOICE_DISCLOSURE } from './tts-command.js'

export { VOICE_DISCLOSURE } from './tts-command.js'
export type { SpeechSettings } from './tts-command.js'

export interface VoiceReplies {
  transcribe(audio: InboundAudio): Promise<string>
  /** The synthesized speech, as `audio/mpeg` bytes. */
  speak(text: string): Promise<Uint8Array>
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

/**
 * `ctx` with every reply spoken: the text becomes one audio attachment captioned
 * {@link VOICE_DISCLOSURE}, and falls back to the text when speech or the upload fails. How each
 * went is recorded for `/tts status`.
 */
function spokenContext(event: MessageEvent, ctx: GatewayContext, voice: VoiceReplies, attempts: Map<string, SpeechAttempt>): GatewayContext {
  const key = speechChatKey(event)
  return {
    event,
    reply: async (answer, opts) => {
      let reason: string
      try {
        const data = await voice.speak(answer)
        const sent = await ctx.reply(VOICE_DISCLOSURE, { attachments: [{ kind: 'audio', mediaType: SPEECH_MEDIA_TYPE, data, filename: 'reply.mp3' }] })
        if (sent.ok) {
          attempts.set(key, { at: new Date(), outcome: 'spoken' })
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
}

/**
 * Runs inside the gateway handler, after owner and group authorization. A voice note is
 * transcribed and answered; with `speech`, its `/tts` settings decide which answers are spoken
 * (by default only those to voice notes) and `/tts` is answered here. Without `speech`, every
 * answer to a voice note is spoken and `/tts` is an ordinary message.
 */
export function withVoiceReplies(handler: GatewayHandler, voice: VoiceReplies | undefined, speech?: SpeechSettings): GatewayHandler {
  const attempts = new Map<string, SpeechAttempt>()
  const port = { speak: voice === undefined ? undefined : (text: string) => voice.speak(text), lastAttempt: (key: string) => attempts.get(key) }
  return async (event, ctx) => {
    const audio = event.audio
    const key = speechChatKey(event)
    if (audio === undefined) {
      const arg = speech === undefined ? undefined : ttsArgument(event.text)
      if (arg !== undefined) return answerTts(speech!, port, event, ctx, arg)
      const spoken = voice !== undefined && speech?.replies.speaks(key, { inboundAudio: false }) === true && !isCommand(event.text)
      return handler(event, spoken ? spokenContext(event, ctx, voice, attempts) : ctx)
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
    await handler(transcribed, spoken ? spokenContext(transcribed, ctx, voice, attempts) : { ...ctx, event: transcribed })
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

/** Opt in with a separate audio credential; the chat model remains LOOPCLAW_MODEL. */
export function configuredVoiceReplies(
  env: Readonly<Record<string, string | undefined>>,
  request: typeof fetch = fetch,
): VoiceReplies | undefined {
  const key = env.LOOPCLAW_VOICE_OPENAI_API_KEY?.trim()
  // Voice stays a Telegram feature: the token is only a switch here; the adapter does the transport.
  const token = env.LOOPCLAW_TELEGRAM_TOKEN?.trim()
  if (!key || !token) return undefined
  const call = (url: string | URL, init?: RequestInit): Promise<Response> => request(url, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  return {
    async transcribe(audio) {
      if (audio.size !== undefined && audio.size > MAX_AUDIO_BYTES) throw new Error('audio too large')
      const buffer = await audio.read()
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_AUDIO_BYTES) throw new Error('invalid audio size')
      const response = await handleSttRequest(
        { audio: { buffer, mimeType: audio.mediaType, filename: 'voice.ogg' } },
        { provider: 'openai', apiKey: key, model: 'gpt-4o-mini-transcribe', endpoint: '/' },
        { fetchImpl: call, timeoutMs: TIMEOUT_MS },
      )
      if (!response.ok) throw new Error('voice request failed')
      const result: unknown = await response.json()
      if (!record(result) || typeof result.transcript !== 'string') throw new Error('invalid transcription')
      return result.transcript
    },
    async speak(text) {
      if (text.length > 4096) throw new Error('answer too long for speech')
      return bytes(await handleTtsRequest(
        { text, voice: 'alloy' },
        { provider: 'openai', apiKey: key, model: 'gpt-4o-mini-tts', voice: 'alloy', endpoint: '/' },
        { fetchImpl: call, timeoutMs: TIMEOUT_MS },
      ))
    },
  }
}
