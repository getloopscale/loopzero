import { readFileSync } from 'node:fs'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { HostError } from '../host-error.js'
import { DEFAULT_SPEECH_LIMIT, SPEECH_LIMIT_RANGE } from './speech-plan.js'

/** Why the spoken replies refused: a file it cannot use, or a `/tts` argument it cannot read. */
export class SpokenRepliesError extends HostError {
  constructor(
    code: 'unreadable' | 'malformed' | 'usage' | 'invalid_limit',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'SpokenRepliesError'
  }
}

/**
 * When an assistant answers with speech: `always`, every answer; `inbound`, only the answer to a
 * voice note; `off`, never. OpenClaw's auto modes of the same names.
 */
export type SpokenReplyMode = 'always' | 'inbound' | 'off'

/** One chat's override: `on` speaks every answer there, `off` none. */
export type ChatSpeechOverride = 'on' | 'off'

/** Which setting decided a chat's mode. */
export type SpokenModeSource = 'chat' | 'default' | 'initial'

/**
 * How every spoken text is made, for the whole instance: OpenClaw's `/tts limit`, `/tts summary`,
 * `/tts provider` and `/tts persona`.
 */
export interface SpeechPreferences {
  /** The longest spoken text, in characters ({@link SPEECH_LIMIT_RANGE}). */
  readonly limit: number
  /** Whether a longer text is summarized (`true`) or cut (`false`). */
  readonly summarize: boolean
  /** The provider tried first; absent: the order the providers were set up in. */
  readonly provider?: string
  /** The persona spoken with; absent: none. */
  readonly persona?: string
}

/** The speech settings of an assistant, per chat, with the instance-wide default under them. */
export interface SpokenReplies {
  /** The mode that holds in `chatKey`, and which setting decided it. */
  modeFor(chatKey: string): { readonly mode: SpokenReplyMode; readonly source: SpokenModeSource }
  /** Whether the answer to a message of `chatKey` is spoken; `inboundAudio` when it was a voice note. */
  speaks(chatKey: string, message: { readonly inboundAudio: boolean }): boolean
  /** Set the instance-wide mode (`/tts on|off`) and save it. A failed save changes nothing. */
  setDefault(mode: SpokenReplyMode): Promise<void>
  /**
   * Set (`on`, `off`) or drop (`undefined`) the override of `chatKey`, and save it; `false` when
   * nothing changed. A failed save changes nothing.
   */
  setChat(chatKey: string, override: ChatSpeechOverride | undefined): Promise<boolean>
  /** The instance-wide speech preferences, defaults filled in. */
  preferences(): SpeechPreferences
  /**
   * Change the preferences named in `change` and save them; `undefined` for `provider` or `persona`
   * drops the choice. A limit outside {@link SPEECH_LIMIT_RANGE} is a `SpokenRepliesError`
   * (`invalid_limit`). A failed save changes nothing.
   */
  setPreferences(change: {
    readonly limit?: number
    readonly summarize?: boolean
    readonly provider?: string
    readonly persona?: string
  }): Promise<void>
}

export interface SpokenRepliesOptions {
  /** Where the settings are kept across restarts. Absent: in memory only. */
  readonly file?: string
  /** The mode before anyone changed it. Default: `inbound`. */
  readonly initial?: SpokenReplyMode
}

/** Version 2 adds the preferences; version 1, which had none, is still read. */
interface SpokenRepliesFile {
  readonly version: 2
  readonly mode?: SpokenReplyMode
  readonly chats: Readonly<Record<string, ChatSpeechOverride>>
  readonly limit?: number
  readonly summarize?: boolean
  readonly provider?: string
  readonly persona?: string
}

interface Settings {
  readonly mode: SpokenReplyMode | undefined
  readonly chats: ReadonlyMap<string, ChatSpeechOverride>
  readonly limit?: number
  readonly summarize?: boolean
  readonly provider?: string
  readonly persona?: string
}

const MODES: ReadonlySet<unknown> = new Set<SpokenReplyMode>(['always', 'inbound', 'off'])
const OVERRIDES: ReadonlySet<unknown> = new Set<ChatSpeechOverride>(['on', 'off'])

const isMode = (value: unknown): value is SpokenReplyMode => MODES.has(value)
const isOverride = (value: unknown): value is ChatSpeechOverride => OVERRIDES.has(value)

const inLimitRange = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= SPEECH_LIMIT_RANGE.min &&
  value <= SPEECH_LIMIT_RANGE.max

const optionalId = (value: unknown): boolean =>
  value === undefined || (typeof value === 'string' && value.trim() !== '')

/** The message of a limit outside the range, OpenClaw's wording. */
const LIMIT_RANGE_MESSAGE = `Limit must be between ${String(SPEECH_LIMIT_RANGE.min)} and ${String(SPEECH_LIMIT_RANGE.max)} characters.`

function load(file: string): Settings {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { mode: undefined, chats: new Map() }
    throw new SpokenRepliesError(
      'unreadable',
      `${file} cannot be read (${code ?? 'unknown error'})`,
      {
        cause: error,
      },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new SpokenRepliesError(
      'malformed',
      `${file} is not JSON; move it aside to start from the default speech settings`,
      { cause: error },
    )
  }
  const body = parsed as
    | (Partial<Omit<SpokenRepliesFile, 'version'>> & { version?: unknown })
    | null
  const chats = body?.chats ?? {}
  if (
    (body?.version !== 1 && body?.version !== 2) ||
    (body.mode !== undefined && !isMode(body.mode)) ||
    typeof chats !== 'object' ||
    Array.isArray(chats) ||
    !Object.values(chats).every(isOverride) ||
    // Version 1 had no preferences, so a file of that version holding one is not one it wrote.
    (body.version === 1 &&
      (body.limit !== undefined ||
        body.summarize !== undefined ||
        body.provider !== undefined ||
        body.persona !== undefined)) ||
    (body.limit !== undefined && !inLimitRange(body.limit)) ||
    (body.summarize !== undefined && typeof body.summarize !== 'boolean') ||
    !optionalId(body.provider) ||
    !optionalId(body.persona)
  ) {
    throw new SpokenRepliesError(
      'malformed',
      `${file} is not a spoken replies file (expected {"version":2,"mode":"always|inbound|off","chats":{"<chat>":"on|off"},"limit":100-4096,"summarize":true|false,"provider":"<id>","persona":"<id>"})`,
    )
  }
  return {
    mode: body.mode,
    chats: new Map(Object.entries(chats)),
    ...(body.limit === undefined ? {} : { limit: body.limit }),
    ...(body.summarize === undefined ? {} : { summarize: body.summarize }),
    ...(body.provider === undefined ? {} : { provider: body.provider }),
    ...(body.persona === undefined ? {} : { persona: body.persona }),
  }
}

/**
 * Open the speech settings behind a `/tts` command: an instance-wide mode, and an override per
 * chat that wins over it. With `file`, they are read from it (a missing file is the defaults) and
 * every change is saved to it atomically, mode 0600, one change at a time in the order asked; a
 * file that is not one of these is refused with {@link SpokenRepliesError} and left as it is.
 */
export function openSpokenReplies(options: SpokenRepliesOptions = {}): SpokenReplies {
  const initial = options.initial ?? 'inbound'
  const { file } = options
  let settings: Settings = file === undefined ? { mode: undefined, chats: new Map() } : load(file)
  let changes: Promise<unknown> = Promise.resolve()

  /** One change at a time, each from the settings the previous one left; `undefined`: no change. */
  const change = (next: (current: Settings) => Settings | undefined): Promise<boolean> => {
    const run = changes.then(async () => {
      const updated = next(settings)
      if (updated === undefined) return false
      if (file !== undefined) {
        const body: SpokenRepliesFile = {
          version: 2,
          ...(updated.mode === undefined ? {} : { mode: updated.mode }),
          chats: Object.fromEntries(updated.chats),
          ...(updated.limit === undefined ? {} : { limit: updated.limit }),
          ...(updated.summarize === undefined ? {} : { summarize: updated.summarize }),
          ...(updated.provider === undefined ? {} : { provider: updated.provider }),
          ...(updated.persona === undefined ? {} : { persona: updated.persona }),
        }
        await replaceFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
      }
      settings = updated
      return true
    })
    changes = run.catch(() => undefined)
    return run
  }

  const modeFor: SpokenReplies['modeFor'] = (chatKey) => {
    const override = settings.chats.get(chatKey)
    if (override !== undefined)
      return { mode: override === 'on' ? 'always' : 'off', source: 'chat' }
    return settings.mode === undefined
      ? { mode: initial, source: 'initial' }
      : { mode: settings.mode, source: 'default' }
  }

  return {
    modeFor,
    speaks(chatKey, message) {
      const { mode } = modeFor(chatKey)
      return mode === 'always' || (mode === 'inbound' && message.inboundAudio)
    },
    async setDefault(mode) {
      await change((current) => ({ ...current, mode }))
    },
    setChat: (chatKey, override) =>
      change((current) => {
        if (current.chats.get(chatKey) === override) return undefined
        const chats = new Map(current.chats)
        if (override === undefined) chats.delete(chatKey)
        else chats.set(chatKey, override)
        return { ...current, chats }
      }),
    preferences: () => ({
      limit: settings.limit ?? DEFAULT_SPEECH_LIMIT,
      summarize: settings.summarize ?? true,
      ...(settings.provider === undefined ? {} : { provider: settings.provider }),
      ...(settings.persona === undefined ? {} : { persona: settings.persona }),
    }),
    async setPreferences(preferences) {
      if (preferences.limit !== undefined && !inLimitRange(preferences.limit)) {
        throw new SpokenRepliesError('invalid_limit', LIMIT_RANGE_MESSAGE)
      }
      await change((current) => {
        const next: { -readonly [K in keyof Settings]: Settings[K] } = { ...current }
        if (preferences.limit !== undefined) next.limit = preferences.limit
        if (preferences.summarize !== undefined) next.summarize = preferences.summarize
        if ('provider' in preferences) {
          if (preferences.provider === undefined) delete next.provider
          else next.provider = preferences.provider
        }
        if ('persona' in preferences) {
          if (preferences.persona === undefined) delete next.persona
          else next.persona = preferences.persona
        }
        return next
      })
    },
  }
}

/** What a `/tts` command asks for. */
export type TtsCommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'help' }
  | { readonly kind: 'latest' }
  | { readonly kind: 'default'; readonly mode: SpokenReplyMode }
  | { readonly kind: 'chat'; readonly override: ChatSpeechOverride | undefined }
  | { readonly kind: 'audio'; readonly text: string }
  /** `limit` alone shows the limit; with a number, sets it. */
  | { readonly kind: 'limit'; readonly limit?: number }
  /** `summary` alone shows the setting; `on` or `off` sets it. */
  | { readonly kind: 'summary'; readonly summarize?: boolean }
  /** `provider` alone lists the providers; with an id, prefers it; `auto` drops the choice. */
  | { readonly kind: 'provider'; readonly choice?: { readonly provider: string | undefined } }
  /** `persona` alone lists the personas; with an id, speaks with it; `off` drops it. */
  | { readonly kind: 'persona'; readonly choice?: { readonly persona: string | undefined } }

/** The usage line of `/tts`. */
export const TTS_USAGE =
  'Usage: /tts [status] | /tts on|off|inbound | /tts chat on|off|default | /tts audio <text> | /tts latest | /tts limit [100-4096] | /tts summary [on|off] | /tts provider [id|auto] | /tts persona [id|off]'

const usage = (): SpokenRepliesError => new SpokenRepliesError('usage', TTS_USAGE)

/** The `/tts` commands that are one word, or none. */
const SINGLE_WORD_COMMANDS: ReadonlyMap<string, TtsCommand> = new Map<string, TtsCommand>([
  ['', { kind: 'status' }],
  ['status', { kind: 'status' }],
  ['help', { kind: 'help' }],
  ['latest', { kind: 'latest' }],
  ['on', { kind: 'default', mode: 'always' }],
  ['off', { kind: 'default', mode: 'off' }],
  ['inbound', { kind: 'default', mode: 'inbound' }],
])

/**
 * Read the argument of a `/tts` command, OpenClaw's syntax: nothing or `status`, `on` (every
 * answer spoken), `off`, `inbound` (only answers to voice notes), `chat on|off|default` (this
 * chat's override), `audio <text>` (speak a text once), `latest` (speak the last answer once),
 * `limit [n]`, `summary [on|off]`, `provider [id|auto]`, `persona [id|off]` and `help`. A limit
 * outside 100 to 4096 is a {@link SpokenRepliesError} (`invalid_limit`); anything else unread is
 * one (`usage`) carrying {@link TTS_USAGE}.
 */
export function parseTtsCommand(arg: string): TtsCommand {
  const text = arg.trim()
  const [first = '', ...rest] = text.split(/\s+/)
  const verb = first.toLowerCase()
  if (verb === 'audio') {
    const spoken = text.slice(first.length).trim()
    if (spoken === '') throw usage()
    return { kind: 'audio', text: spoken }
  }
  if (verb === 'chat') {
    const [choice = '', ...extra] = rest.map((word) => word.toLowerCase())
    if (extra.length === 0 && choice === 'default') return { kind: 'chat', override: undefined }
    if (extra.length > 0 || !isOverride(choice)) throw usage()
    return { kind: 'chat', override: choice }
  }
  const words = rest.map((word) => word.toLowerCase())
  if (words.length <= 1) {
    const value: string | undefined = words.length === 0 ? undefined : words[0]
    switch (verb) {
      case 'limit': {
        if (value === undefined) return { kind: 'limit' }
        const limit = /^\d+$/.test(value) ? Number(value) : Number.NaN
        if (!inLimitRange(limit)) throw new SpokenRepliesError('invalid_limit', LIMIT_RANGE_MESSAGE)
        return { kind: 'limit', limit }
      }
      case 'summary':
        if (value === undefined) return { kind: 'summary' }
        if (value === 'on' || value === 'off') return { kind: 'summary', summarize: value === 'on' }
        throw usage()
      case 'provider':
        if (value === undefined) return { kind: 'provider' }
        return {
          kind: 'provider',
          choice: { provider: value === 'auto' || value === 'default' ? undefined : value },
        }
      case 'persona':
        if (value === undefined) return { kind: 'persona' }
        return {
          kind: 'persona',
          choice: {
            persona: value === 'off' || value === 'none' || value === 'default' ? undefined : value,
          },
        }
    }
  }
  const single = rest.length === 0 ? SINGLE_WORD_COMMANDS.get(verb) : undefined
  if (single === undefined) throw usage()
  return single
}
