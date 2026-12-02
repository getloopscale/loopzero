import { readFileSync } from 'node:fs'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { HostError } from '../host-error.js'

/** Why the spoken replies refused: a file it cannot use, or a `/tts` argument it cannot read. */
export class SpokenRepliesError extends HostError {
  constructor(
    code: 'unreadable' | 'malformed' | 'usage',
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
}

export interface SpokenRepliesOptions {
  /** Where the settings are kept across restarts. Absent: in memory only. */
  readonly file?: string
  /** The mode before anyone changed it. Default: `inbound`. */
  readonly initial?: SpokenReplyMode
}

interface SpokenRepliesFile {
  readonly version: 1
  readonly mode?: SpokenReplyMode
  readonly chats: Readonly<Record<string, ChatSpeechOverride>>
}

interface Settings {
  readonly mode: SpokenReplyMode | undefined
  readonly chats: ReadonlyMap<string, ChatSpeechOverride>
}

const MODES: ReadonlySet<unknown> = new Set<SpokenReplyMode>(['always', 'inbound', 'off'])
const OVERRIDES: ReadonlySet<unknown> = new Set<ChatSpeechOverride>(['on', 'off'])

const isMode = (value: unknown): value is SpokenReplyMode => MODES.has(value)
const isOverride = (value: unknown): value is ChatSpeechOverride => OVERRIDES.has(value)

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
  const body = parsed as Partial<SpokenRepliesFile> | null
  const chats = body?.chats ?? {}
  if (
    body?.version !== 1 ||
    (body.mode !== undefined && !isMode(body.mode)) ||
    typeof chats !== 'object' ||
    Array.isArray(chats) ||
    !Object.values(chats).every(isOverride)
  ) {
    throw new SpokenRepliesError(
      'malformed',
      `${file} is not a spoken replies file (expected {"version":1,"mode":"always|inbound|off","chats":{"<chat>":"on|off"}})`,
    )
  }
  return { mode: body.mode, chats: new Map(Object.entries(chats)) }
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
          version: 1,
          ...(updated.mode === undefined ? {} : { mode: updated.mode }),
          chats: Object.fromEntries(updated.chats),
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

/** The usage line of `/tts`. */
export const TTS_USAGE =
  'Usage: /tts [status] | /tts on|off|inbound | /tts chat on|off|default | /tts audio <text> | /tts latest'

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
 * chat's override), `audio <text>` (speak a text once), `latest` (speak the last answer once) and
 * `help`. Anything else is a {@link SpokenRepliesError} (`usage`) carrying {@link TTS_USAGE}.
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
  const single = rest.length === 0 ? SINGLE_WORD_COMMANDS.get(verb) : undefined
  if (single === undefined) throw usage()
  return single
}
