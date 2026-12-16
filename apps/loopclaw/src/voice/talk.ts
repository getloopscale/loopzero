/**
 * Talk mode in the WebChat (OC-100) and its wake-word gate (OC-101).
 *
 * The session logic, voice-activity detection and the browser capture are the framework's
 * (`loopzero-host/talk`, `loopzero-host/talk-capture`); this module reads the settings, supplies the
 * speech backends and adapts a WebChat turn runner to the session's `respond`.
 */

import {
  createTalkRoutes,
  encodeWav,
  loadWakeAssets,
  type PcmAudio,
  TalkError,
  type TalkRoutes,
  type TalkSpeech,
  type WakeAssets,
} from 'loopzero-host/talk'

import type { TurnRunner } from '../control-plane/turn.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { WEBCHAT_ROUTE } from '../webchat/paths.js'
import { createChatVoice, readRealtimeTalk, type RealtimeTalkSettings, type RealtimeVoiceFactory } from './realtime-voice.js'

/** Where the WebChat's talk routes live; the page's talk button uses the same path. */
export const WEBCHAT_TALK_PATH = `${WEBCHAT_ROUTE}/talk`

export const DEFAULT_TALK_BASE_URL = 'https://openrouter.ai/api/v1'
/**
 * A dedicated speech-to-text model. A chat model given the audio (`input_audio`) is no substitute:
 * on 2026-12-01 `google/gemini-2.5-flash-lite` answered a recorded question ("Berlin") instead of
 * transcribing it, even with a system prompt forbidding that.
 */
export const DEFAULT_TRANSCRIPTION_MODEL = 'openai/gpt-4o-mini-transcribe'
export const DEFAULT_SPEECH_MODEL = 'hexgrad/kokoro-82m'
export const DEFAULT_SPEECH_VOICE = 'af_heart'

export interface TalkSettings {
  readonly apiKey: string
  readonly baseUrl: string
  readonly transcriptionModel: string
  readonly speechModel: string
  readonly voice: string
  readonly wakeWords: readonly string[]
  /**
   * Where the wake word is heard (OC-101). `device`: in the browser, which sends no audio until it
   * hears it (`loopzero-host/talk-wake`); the server still checks the transcript. `server`: every
   * utterance is transcribed and the transcript is checked.
   */
  readonly wakeDetection: 'device' | 'server'
  /** Where the built wake engine is; default the framework's (`~/.loopzero/talk-wake/engine/...`). */
  readonly wakeEngineDir?: string
  /** Where the fetched wake model is; default the framework's (`~/.loopzero/talk-wake/models/...`). */
  readonly wakeModelDir?: string
  readonly silenceMs?: number
  /** One model hears and speaks; the transcription and speech settings are then not used. */
  readonly realtime?: RealtimeTalkSettings
}

type Env = Readonly<Record<string, string | undefined>>

/**
 * Talk mode is off unless `LOOPCLAW_TALK=on`. It then needs a key for the speech endpoints:
 * `LOOPCLAW_TALK_API_KEY`, or `OPENROUTER_API_KEY` when the base URL is OpenRouter's. A realtime voice
 * ({@link readRealtimeTalk}) has a key of its own and needs neither.
 */
export function readTalkSettings(env: Env): TalkSettings | undefined {
  const switched = (env.LOOPCLAW_TALK ?? '').trim()
  if (switched === '' || switched === 'off') return undefined
  if (switched !== 'on') {
    throw new LoopClawConfigError('LOOPCLAW_TALK must be "on" or "off"', { variable: 'LOOPCLAW_TALK' })
  }
  const baseUrl = (env.LOOPCLAW_TALK_BASE_URL ?? DEFAULT_TALK_BASE_URL).trim().replace(/\/+$/, '')
  if (!/^https?:\/\//.test(baseUrl)) {
    throw new LoopClawConfigError('LOOPCLAW_TALK_BASE_URL must be an http(s) URL', {
      variable: 'LOOPCLAW_TALK_BASE_URL',
    })
  }
  const apiKey = (
    env.LOOPCLAW_TALK_API_KEY ?? (baseUrl === DEFAULT_TALK_BASE_URL ? env.OPENROUTER_API_KEY : undefined) ?? ''
  ).trim()
  const wakeWords = (env.LOOPCLAW_TALK_WAKE_WORDS ?? '')
    .split(',')
    .map((word) => word.trim())
    .filter((word) => word !== '')
  const realtime = readRealtimeTalk(env, wakeWords)
  if (apiKey === '' && realtime === undefined) {
    throw new LoopClawConfigError(
      'LOOPCLAW_TALK=on needs LOOPCLAW_TALK_API_KEY (or OPENROUTER_API_KEY for the default OpenRouter endpoint)',
      { variable: 'LOOPCLAW_TALK_API_KEY' },
    )
  }
  const silence = (env.LOOPCLAW_TALK_SILENCE_MS ?? '').trim()
  if (silence !== '' && (!/^\d+$/.test(silence) || Number(silence) < 100)) {
    throw new LoopClawConfigError('LOOPCLAW_TALK_SILENCE_MS must be a whole number of at least 100', {
      variable: 'LOOPCLAW_TALK_SILENCE_MS',
    })
  }
  const detection = (env.LOOPCLAW_TALK_WAKE_DETECTION ?? '').trim() || 'device'
  if (detection !== 'device' && detection !== 'server') {
    throw new LoopClawConfigError('LOOPCLAW_TALK_WAKE_DETECTION must be "device" or "server"', {
      variable: 'LOOPCLAW_TALK_WAKE_DETECTION',
    })
  }
  const engineDir = (env.LOOPCLAW_TALK_WAKE_ENGINE_DIR ?? '').trim()
  const modelDir = (env.LOOPCLAW_TALK_WAKE_MODEL_DIR ?? '').trim()
  return {
    apiKey,
    baseUrl,
    transcriptionModel: env.LOOPCLAW_TALK_TRANSCRIPTION_MODEL?.trim() || DEFAULT_TRANSCRIPTION_MODEL,
    speechModel: env.LOOPCLAW_TALK_SPEECH_MODEL?.trim() || DEFAULT_SPEECH_MODEL,
    voice: env.LOOPCLAW_TALK_VOICE?.trim() || DEFAULT_SPEECH_VOICE,
    wakeWords,
    wakeDetection: detection,
    ...(engineDir === '' ? {} : { wakeEngineDir: engineDir }),
    ...(modelDir === '' ? {} : { wakeModelDir: modelDir }),
    ...(silence === '' ? {} : { silenceMs: Number(silence) }),
    ...(realtime === undefined ? {} : { realtime }),
  }
}

/**
 * The on-device wake detector's files, when the wake word is heard on the device. A missing or
 * altered engine or model stops the start with the command that provides it.
 */
function wakeAssetsFor(settings: TalkSettings): WakeAssets | undefined {
  if (settings.wakeWords.length === 0 || settings.wakeDetection !== 'device') return undefined
  try {
    return loadWakeAssets({
      wakeWords: settings.wakeWords,
      ...(settings.wakeEngineDir === undefined ? {} : { engineDir: settings.wakeEngineDir }),
      ...(settings.wakeModelDir === undefined ? {} : { modelDir: settings.wakeModelDir }),
    })
  } catch (error) {
    if (!(error instanceof TalkError)) throw error
    throw new LoopClawConfigError(
      `on-device wake detection is not ready: ${error.message}. The model is fetched by \`loopclaw talk fetch-wake-model\`; to transcribe every utterance on the server instead, set LOOPCLAW_TALK_WAKE_DETECTION=server`,
      { variable: 'LOOPCLAW_TALK_WAKE_DETECTION' },
    )
  }
}

/** A speech endpoint answered with a failure. The body is cut short so a key never reaches a log whole. */
export class TalkProviderError extends Error {
  constructor(
    readonly operation: 'transcription' | 'speech',
    readonly status: number,
    detail: string,
  ) {
    super(`talk ${operation} failed: HTTP ${status}: ${detail.slice(0, 300)}`)
    this.name = 'TalkProviderError'
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

const SPEECH_MEDIA_TYPE = 'audio/mpeg'
const MAX_SPEECH_CHARACTERS = 4096

/**
 * The two speech backends over an OpenAI-compatible API (OpenRouter by default):
 * `POST /audio/transcriptions` (multipart) and `POST /audio/speech`.
 *
 * `loopzero-sdk-tools/voice` (`createChatAudioTranscriber`, `createOpenAiCompatibleSpeechSynthesizer`)
 * is the framework home of these calls, but the `loopzero-sdk-tools` this app installs (0.1.0) does
 * not export it yet. Replace this function with those two once a release that does is installed.
 */
export function createTalkBackends(
  settings: TalkSettings,
  request: Fetch = (url, init) => fetch(url, init),
): {
  transcribe(utterance: PcmAudio, signal: AbortSignal): Promise<string>
  speak(text: string, signal: AbortSignal): Promise<TalkSpeech>
} {
  const jsonHeaders = {
    authorization: `Bearer ${settings.apiKey}`,
    'content-type': 'application/json',
  }
  return {
    async transcribe(utterance, signal) {
      const form = new FormData()
      form.append('model', settings.transcriptionModel)
      form.append('file', new Blob([Buffer.from(encodeWav(utterance))], { type: 'audio/wav' }), 'utterance.wav')
      // The wake words as vocabulary, so a made-up name is spelled the way the gate expects it.
      if (settings.wakeWords.length > 0) form.append('prompt', settings.wakeWords.join(', '))
      const response = await request(`${settings.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${settings.apiKey}` },
        signal,
        redirect: 'error',
        body: form,
      })
      if (!response.ok) throw new TalkProviderError('transcription', response.status, await response.text())
      const body = (await response.json()) as { text?: unknown }
      if (typeof body.text !== 'string') {
        throw new TalkProviderError('transcription', response.status, 'the answer holds no transcript text')
      }
      return body.text
    },
    async speak(text, signal) {
      const input = text.length > MAX_SPEECH_CHARACTERS ? `${text.slice(0, MAX_SPEECH_CHARACTERS)}…` : text
      const response = await request(`${settings.baseUrl}/audio/speech`, {
        method: 'POST',
        headers: jsonHeaders,
        signal,
        redirect: 'error',
        body: JSON.stringify({
          model: settings.speechModel,
          input,
          voice: settings.voice,
          response_format: 'mp3',
        }),
      })
      if (!response.ok) throw new TalkProviderError('speech', response.status, await response.text())
      const audio = new Uint8Array(await response.arrayBuffer())
      if (audio.byteLength === 0) throw new TalkProviderError('speech', response.status, 'the answer holds no audio')
      return { audio, mediaType: SPEECH_MEDIA_TYPE }
    },
  }
}

/** A WebChat turn as the session's `respond`: the chat's own session agent, so voice and typed turns share history. */
export async function respondWithTurn(runner: TurnRunner, text: string, signal: AbortSignal): Promise<string> {
  let streamed = ''
  let result: string | undefined
  let streamedError: string | undefined
  const outcome = await runner(
    text,
    (event) => {
      if (event.type === 'text_delta') streamed += event.content
      else if (event.type === 'done' && typeof event.result === 'string') result = event.result
      else if (event.type === 'error') streamedError = `${event.code}: ${event.message}`
    },
    signal,
  )
  if (!outcome.ok) throw new Error(`the talk turn ended ${outcome.code}: ${outcome.reason}`)
  if (streamedError !== undefined) throw new Error(`the talk turn streamed an error: ${streamedError}`)
  return result ?? streamed
}

/** The WebChat's talk routes: one talk session per chat id, answering through that chat's turns. */
export function createWebchatTalk(
  settings: TalkSettings,
  turnFor: (chatId: string) => TurnRunner,
  write: (line: string) => void,
  request?: Fetch,
  openVoice?: RealtimeVoiceFactory,
): TalkRoutes {
  const backends = createTalkBackends(settings, request)
  const wake = wakeAssetsFor(settings)
  const report = (error: unknown): void => {
    write(`talk: ${error instanceof Error ? error.message : String(error)}`)
  }
  return createTalkRoutes({
    basePath: WEBCHAT_TALK_PATH,
    describe: () => ({ wakeWords: settings.wakeWords }),
    ...(settings.silenceMs === undefined ? {} : { segmenter: { silenceMs: settings.silenceMs } }),
    onError: report,
    ...(wake === undefined ? {} : { wake }),
    sessionFor: (chatId) => {
      const runner = turnFor(chatId)
      const { realtime } = settings
      if (realtime !== undefined) {
        const ask = (text: string, signal: AbortSignal): Promise<string> => respondWithTurn(runner, text, signal)
        return { realtime: () => createChatVoice(realtime, ask, openVoice), onError: report }
      }
      return {
        transcribe: backends.transcribe,
        speak: backends.speak,
        respond: (text, signal) => respondWithTurn(runner, text, signal),
        wakeWords: settings.wakeWords,
        onError: report,
      }
    },
  })
}
