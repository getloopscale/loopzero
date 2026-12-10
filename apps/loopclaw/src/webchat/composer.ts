import { AsyncLocalStorage } from 'node:async_hooks'

import { BodyTooLargeError, readCappedBody } from 'loopzero-agents/bridge'
import type { SDKUserMessage } from 'loopzero-sdk'

import { parseFallbackModels, THINKING_LEVELS } from '../agent/create-agent.js'
import { MAX_MESSAGE_BYTES } from '../control-plane/limits.js'
import { isWebchatOwner } from './chat-id.js'
import { WEBCHAT_CHAT_PATH } from './paths.js'

/**
 * What the WebChat composer sends with a message (getloopscale/loopzero#56): files for the turn, a
 * model from the configured list and a reasoning effort, the `/think` levels.
 */
export interface Composer {
  readonly model?: string
  readonly effort?: string
  /**
   * The chat's permission mode, an owner's only (#77): `default` follows the instance, `read-only`
   * refuses the tools that write or run, `ask` puts each shell command to the owner, `auto-review`
   * puts it to a reviewer model instead, `full` runs it with no question and outside the sandbox, as
   * `/elevated on` does.
   */
  readonly permission?: PermissionMode
  readonly attachments?: readonly Attachment[]
}

/** One file of the turn, as the page reads it: its bytes in base64. */
export interface Attachment {
  readonly name: string
  readonly type: string
  readonly data: string
}

/** The permission modes the composer offers. */
export const PERMISSION_MODES = ['default', 'read-only', 'ask', 'auto-review', 'full'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** A composer this instance refuses: the message names what to change. */
export class ComposerError extends Error {
  override readonly name = 'ComposerError'
}

/** Files one message may carry. */
const MAX_FILES = 5
/** The largest file, decoded: 4 MiB. */
const MAX_FILE_BYTES = 4 * 1024 * 1024
/** The largest chat post a composer may come in: five files of 4 MiB in base64, and the message. */
export const MAX_COMPOSER_POST_BYTES = 28 * 1024 * 1024
/** Images the model gets as images. */
const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])
/** Files the model gets as text in the message. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'application/json',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
  'application/javascript',
  'application/typescript',
  'application/x-sh',
])
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const isText = (type: string): boolean => type.startsWith('text/') || TEXT_TYPES.has(type)

function providerOf(model: string): string {
  const slash = model.indexOf('/')
  return slash > 0 ? model.slice(0, slash) : ''
}

/**
 * The models the picker offers: `LOOPCLAW_MODEL` first, then the `LOOPCLAW_MODEL_FALLBACK` and
 * `LOOPCLAW_FAST_MODEL` models of the same provider, once each. A pick is sent on the session's own
 * agent with the SDK's per-send `model`, so it runs on `LOOPCLAW_MODEL`'s key, as `/fast` does.
 */
export function pickableModels(env: Readonly<Record<string, string | undefined>>): string[] {
  const main = env.LOOPCLAW_MODEL?.trim() ?? ''
  if (main === '') return []
  const others = [
    ...parseFallbackModels(env.LOOPCLAW_MODEL_FALLBACK),
    env.LOOPCLAW_FAST_MODEL?.trim() ?? '',
  ]
  const same = others.filter((model) => model !== '' && providerOf(model) === providerOf(main))
  return [...new Set([main, ...same])]
}

function readAttachment(raw: unknown): Attachment {
  const { name, type, data } = (raw ?? {}) as Record<string, unknown>
  if (
    typeof name !== 'string' ||
    name === '' ||
    typeof type !== 'string' ||
    typeof data !== 'string'
  )
    throw new ComposerError('each attachment needs a name, a type and its data in base64')
  if (!BASE64.test(data)) throw new ComposerError(`${name}: the data is not base64`)
  if (Math.floor((data.length * 3) / 4) > MAX_FILE_BYTES)
    throw new ComposerError(`${name}: a file may be at most 4 MiB`)
  if (!IMAGE_TYPES.has(type) && !isText(type))
    throw new ComposerError(
      `${name}: ${type} cannot be handed to the model; attach an image (PNG, JPEG, GIF, WebP) or a text file`,
    )
  return { name, type, data }
}

/** Check a post's `composer` against this instance; throws {@link ComposerError}. */
export function readComposer(raw: unknown, models: readonly string[]): Composer {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object') throw new ComposerError('composer must be an object')
  const { model, effort, attachments, permission } = raw as Record<string, unknown>
  const read: {
    model?: string
    effort?: string
    permission?: PermissionMode
    attachments?: Attachment[]
  } = {}
  if (permission !== undefined) {
    if (!(PERMISSION_MODES as readonly unknown[]).includes(permission))
      throw new ComposerError(`permission must be one of: ${PERMISSION_MODES.join(', ')}`)
    if (!isWebchatOwner())
      throw new ComposerError(
        "the permission mode is the owner's: open the WebChat signed in as the owner",
      )
    read.permission = permission as PermissionMode
  }
  if (model !== undefined) {
    if (typeof model !== 'string' || !models.includes(model))
      throw new ComposerError(`model must be one of: ${models.join(', ')}`)
    read.model = model
  }
  if (effort !== undefined) {
    if (typeof effort !== 'string' || !(THINKING_LEVELS as readonly string[]).includes(effort))
      throw new ComposerError(`effort must be one of: ${THINKING_LEVELS.join(', ')}`)
    read.effort = effort
  }
  if (attachments !== undefined) {
    if (!Array.isArray(attachments)) throw new ComposerError('attachments must be a list')
    if (attachments.length > MAX_FILES)
      throw new ComposerError('a message may carry at most five files')
    if (attachments.length > 0) read.attachments = attachments.map(readAttachment)
  }
  return read
}

/** The turn's message: the text files appended under their names, the images as images. */
export function composedMessage(message: string, composer: Composer): string | SDKUserMessage {
  const files = composer.attachments ?? []
  if (files.length === 0) return message
  const texts = files
    .filter((file) => isText(file.type))
    .map(
      (file) =>
        `Attached file ${file.name}:\n\`\`\`\n${Buffer.from(file.data, 'base64').toString('utf8')}\n\`\`\``,
    )
  const images = files
    .filter((file) => IMAGE_TYPES.has(file.type))
    .map((file) => ({ data: file.data, mimeType: file.type }))
  const text = [message, ...texts].join('\n\n')
  return images.length === 0 ? { text } : { text, images }
}

const NO_STORE = { 'cache-control': 'no-store' }

const composerRequest = new AsyncLocalStorage<Composer>()

/** The composer of the chat post being answered, or none outside one. */
export function currentComposer(): Composer {
  return composerRequest.getStore() ?? {}
}

/**
 * Ahead of the hosted chat: a chat post's `composer` is checked, taken out of the body and kept
 * readable (`currentComposer`) for the turn that post starts; a refused one answers 400
 * `composer_invalid`. A post `allowed` refuses is passed on unread, for the gate to answer, so no
 * body larger than a message is read before the token is checked.
 */
export function withComposer(
  next: (request: Request) => Promise<Response>,
  allowed: (request: Request) => boolean,
  models: () => readonly string[],
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (
      request.method !== 'POST' ||
      new URL(request.url).pathname !== WEBCHAT_CHAT_PATH ||
      !allowed(request)
    )
      return next(request)
    // Read within the bound, as the hosted chat reads a post: 413 past it, 400 when the client left.
    // A post that does not declare more than a message's bound is held to it, so a plain post past
    // 64 KiB is cut off there whatever it streams; the browser declares the length of one with files.
    const declared = Number(request.headers.get('content-length') ?? '0')
    const bound = declared > MAX_MESSAGE_BYTES ? MAX_COMPOSER_POST_BYTES : MAX_MESSAGE_BYTES
    const bytes = await readCappedBody(request, bound).catch((error: unknown) => {
      if (error instanceof BodyTooLargeError) return undefined
      if (request.signal.aborted) return null
      throw error
    })
    if (bytes === null) return new Response(null, { status: 400, headers: NO_STORE })
    if (bytes === undefined) return new Response(null, { status: 413, headers: NO_STORE })
    const text = new TextDecoder().decode(bytes)
    const forward = (body: string): Request =>
      new Request(request.url, {
        method: 'POST',
        headers: withoutLength(request.headers),
        body,
        signal: request.signal,
      })
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return next(forward(text))
    }
    if (typeof parsed !== 'object' || parsed === null || !('composer' in parsed))
      return next(forward(text))
    const { composer: raw, ...rest } = parsed as Record<string, unknown>
    let composer: Composer
    try {
      composer = readComposer(raw, models())
    } catch (error) {
      if (!(error instanceof ComposerError)) throw error
      return Response.json({ error: 'composer_invalid', message: error.message }, { status: 400 })
    }
    return composerRequest.run(composer, () => next(forward(JSON.stringify(rest))))
  }
}

function withoutLength(headers: Headers): Headers {
  const copy = new Headers(headers)
  copy.delete('content-length')
  return copy
}
