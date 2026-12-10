import { LoopClawConfigError } from '../control-plane/errors.js'
import { DEFAULT_TALK_BASE_URL, DEFAULT_TRANSCRIPTION_MODEL, TalkProviderError } from './talk.js'

type Env = Readonly<Record<string, string | undefined>>

/** Where dictation transcribes (getloopscale/loopzero#76): the talk endpoint, key and model. */
export interface DictationSettings {
  readonly apiKey: string
  readonly baseUrl: string
  readonly transcriptionModel: string
}

/**
 * Dictation is on wherever a key reaches the speech endpoint, without `LOOPCLAW_TALK`: the endpoint,
 * key and transcription model are talk mode's (`LOOPCLAW_TALK_BASE_URL`, `LOOPCLAW_TALK_API_KEY`, else
 * `OPENROUTER_API_KEY` for the default OpenRouter endpoint, `LOOPCLAW_TALK_TRANSCRIPTION_MODEL`).
 * `LOOPCLAW_DICTATION=off` turns it off. Nothing is transcribed until the owner records.
 */
export function readDictationSettings(env: Env): DictationSettings | undefined {
  const switched = (env.LOOPCLAW_DICTATION ?? '').trim()
  if (switched !== '' && switched !== 'on' && switched !== 'off') {
    throw new LoopClawConfigError('LOOPCLAW_DICTATION must be "on" or "off"', { variable: 'LOOPCLAW_DICTATION' })
  }
  if (switched === 'off') return undefined
  const baseUrl = (env.LOOPCLAW_TALK_BASE_URL ?? DEFAULT_TALK_BASE_URL).trim().replace(/\/+$/, '')
  const apiKey = (
    env.LOOPCLAW_TALK_API_KEY ?? (baseUrl === DEFAULT_TALK_BASE_URL ? env.OPENROUTER_API_KEY : undefined) ?? ''
  ).trim()
  if (apiKey === '' || !/^https?:\/\//.test(baseUrl)) return undefined
  return {
    apiKey,
    baseUrl,
    transcriptionModel: env.LOOPCLAW_TALK_TRANSCRIPTION_MODEL?.trim() || DEFAULT_TRANSCRIPTION_MODEL,
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** A recording as the browser made it, transcribed by `POST /audio/transcriptions`. */
export type DictationTranscriber = (audio: Uint8Array, mediaType: string, signal: AbortSignal) => Promise<string>

/** The file name the endpoint reads the format from: `audio/webm;codecs=opus` is `dictation.webm`. */
function fileFor(mediaType: string): { readonly name: string; readonly type: string } {
  const type = mediaType.split(';')[0]!.trim().toLowerCase()
  const extension = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' }[type]
  return { name: `dictation.${extension ?? 'webm'}`, type }
}

export function createDictationTranscriber(
  settings: DictationSettings,
  request: Fetch = (url, init) => fetch(url, init),
): DictationTranscriber {
  return async (audio, mediaType, signal) => {
    const file = fileFor(mediaType)
    const form = new FormData()
    form.append('model', settings.transcriptionModel)
    form.append('file', new Blob([Buffer.from(audio)], { type: file.type }), file.name)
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
  }
}

/**
 * Dictation over the settings `env` holds at each recording, so a key reloaded from the
 * configuration file is the one used (getloopscale/loopzero#49). A bad `LOOPCLAW_DICTATION` fails
 * here, when the WebChat starts.
 */
export function createLiveDictation(
  env: Env,
  request?: Fetch,
): { readonly enabled: () => boolean; readonly dictate: DictationTranscriber } {
  readDictationSettings(env)
  return {
    enabled: () => readDictationSettings(env) !== undefined,
    dictate: async (audio, mediaType, signal) => {
      const settings = readDictationSettings(env)
      if (settings === undefined) {
        throw new Error(
          'dictation is off: set OPENROUTER_API_KEY (or LOOPCLAW_TALK_API_KEY) and leave LOOPCLAW_DICTATION unset or on',
        )
      }
      return createDictationTranscriber(settings, request)(audio, mediaType, signal)
    },
  }
}
