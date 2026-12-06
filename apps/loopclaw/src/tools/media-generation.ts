import { basename } from 'node:path'

import type { OutboundAttachment } from 'loopzero-gateway'
import type { CustomTool } from 'loopzero-sdk'
import {
  createFalMusicGenerator,
  createFalVideoGenerator,
  createMusicGenerateTool,
  createOpenRouterMusicGenerator,
  createOpenRouterVideoGenerator,
  createVideoGenerateTool,
  type MediaFetch,
  type MusicGenerator,
  type SavedMedia,
  type VideoGenerator,
} from 'loopzero-sdk-tools/media-generation'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** One configured backend: the provider, the model it is asked for and the key it is paid with. */
export interface MediaBackend {
  readonly provider: MediaProvider
  readonly model: string
  readonly apiKey: string
  /** `LOOPCLAW_MEDIA_BASE_URL`: the same requests sent to another endpoint. Absent for the provider's own. */
  readonly baseUrl?: string
}

/** What `video_generate` and `music_generate` run on; a missing half leaves that tool off. */
export interface MediaSettings {
  readonly video?: MediaBackend
  readonly music?: MediaBackend
}

type MediaProvider = 'openrouter' | 'fal'

/** The variables each provider's key is read from, in order. */
const PROVIDER_KEYS: Readonly<Record<MediaProvider, readonly string[]>> = {
  openrouter: ['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY'],
  fal: ['FAL_KEY'],
}

const isProvider = (name: string): name is MediaProvider => Object.hasOwn(PROVIDER_KEYS, name)

function readBackend(
  env: Env,
  variable: 'LOOPCLAW_VIDEO_MODEL' | 'LOOPCLAW_MUSIC_MODEL',
): MediaBackend | undefined {
  const value = env[variable]?.trim() ?? ''
  if (value === '') return undefined
  const slash = value.indexOf('/')
  const provider = slash > 0 ? value.slice(0, slash) : ''
  const model = slash > 0 ? value.slice(slash + 1) : ''
  if (!isProvider(provider) || model === '') {
    throw new LoopClawConfigError(
      `${variable} must be <provider>/<model>, with the provider one of ${Object.keys(PROVIDER_KEYS).join(', ')}`,
      { variable },
    )
  }
  const keys = PROVIDER_KEYS[provider]
  const keyName = keys.find((name) => (env[name]?.trim() ?? '') !== '')
  if (keyName === undefined)
    throw new LoopClawConfigError(`${variable} needs ${keys.join(' or ')} for its provider`, {
      variable: keys[0]!,
    })
  const baseUrl = env.LOOPCLAW_MEDIA_BASE_URL?.trim() ?? ''
  return { provider, model, apiKey: env[keyName]!.trim(), ...(baseUrl === '' ? {} : { baseUrl }) }
}

/**
 * `LOOPCLAW_VIDEO_MODEL` and `LOOPCLAW_MUSIC_MODEL` (OC-64), each `<provider>/<model>` with the
 * provider `openrouter` (paid with `OPENROUTER_API_KEY` or `LOOPZERO_API_KEY`) or `fal` (`FAL_KEY`).
 * Both unset leaves media generation off. The start refuses another provider, a bare name or a
 * missing key, naming the variable and never a value.
 */
export function readMediaSettings(env: Env): MediaSettings | undefined {
  const video = readBackend(env, 'LOOPCLAW_VIDEO_MODEL')
  const music = readBackend(env, 'LOOPCLAW_MUSIC_MODEL')
  if (video === undefined && music === undefined) return undefined
  return { ...(video === undefined ? {} : { video }), ...(music === undefined ? {} : { music }) }
}

/** The fal key, when a media setting uses it, for the output and reply masks; OpenRouter's is already there. */
export function mediaSecrets(env: Env): string[] {
  const settings = readMediaSettings(env)
  return [settings?.video, settings?.music]
    .filter((backend): backend is MediaBackend => backend?.provider === 'fal')
    .map((backend) => backend.apiKey)
    .filter((key, index, keys) => keys.indexOf(key) === index)
}

function videoGenerator(backend: MediaBackend, fetchImpl: MediaFetch | undefined): VideoGenerator {
  const common = {
    apiKey: backend.apiKey,
    model: backend.model,
    ...(backend.baseUrl === undefined ? {} : { baseUrl: backend.baseUrl }),
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  }
  return backend.provider === 'fal'
    ? createFalVideoGenerator(common)
    : createOpenRouterVideoGenerator(common)
}

function musicGenerator(backend: MediaBackend, fetchImpl: MediaFetch | undefined): MusicGenerator {
  const common = {
    apiKey: backend.apiKey,
    model: backend.model,
    ...(backend.baseUrl === undefined ? {} : { baseUrl: backend.baseUrl }),
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  }
  return backend.provider === 'fal'
    ? createFalMusicGenerator(common)
    : createOpenRouterMusicGenerator(common)
}

/** The one clip format the platforms that play video in place all take. */
const PLAYABLE_VIDEO = 'video/mp4'

/**
 * The attachment a generated clip goes to the chat as: the `video` kind for an MP4, so a platform
 * with a player (Telegram) shows it in place, and a file for any other format. Where the adapter
 * has no video kind, the reply sends the MP4 again as a file, which Discord and Slack play too.
 */
export function clipAttachment(
  media: Pick<SavedMedia, 'path' | 'mimeType' | 'bytes'>,
): OutboundAttachment {
  const filename = basename(media.path)
  return media.mimeType.toLowerCase() === PLAYABLE_VIDEO
    ? { kind: 'video', filename, mediaType: media.mimeType, data: media.bytes }
    : { kind: 'file', filename, mediaType: media.mimeType, data: media.bytes }
}

/**
 * `video_generate` and `music_generate` over the configured backends, writing under
 * `<projectRoot>/videos` and `<projectRoot>/music`. Each saved clip is handed to `onMedia`, so the
 * turn's reply carries it: a video as {@link clipAttachment} makes it, and a track as audio.
 */
export function mediaTools(
  settings: MediaSettings,
  projectRoot: string,
  onMedia: (attachment: OutboundAttachment) => void = () => undefined,
  fetchImpl?: MediaFetch,
): CustomTool[] {
  const asClip = (media: SavedMedia): void => onMedia(clipAttachment(media))
  const asAudio = (media: SavedMedia): void =>
    onMedia({
      kind: 'audio',
      filename: basename(media.path),
      mediaType: media.mimeType,
      data: media.bytes,
    })
  return [
    ...(settings.video === undefined
      ? []
      : [
          createVideoGenerateTool({
            projectRoot,
            generate: videoGenerator(settings.video, fetchImpl),
            onSaved: asClip,
          }),
        ]),
    ...(settings.music === undefined
      ? []
      : [
          createMusicGenerateTool({
            projectRoot,
            generate: musicGenerator(settings.music, fetchImpl),
            onSaved: asAudio,
          }),
        ]),
  ]
}
