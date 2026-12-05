import { BasePlatformAdapter } from 'loopzero-gateway'
import type {
  BaseMessageEvent,
  ChannelDescriptor,
  MessageEvent,
  OutboundAttachment,
  OutboundMessage,
  SendResult,
} from 'loopzero-gateway'

import { SyntheticChannelError } from './errors.js'

/** The platform name the synthetic adapter reports and its events carry. */
export const SYNTHETIC_PLATFORM = 'synthetic'

/** An inbound event of the synthetic channel: the gateway's base event and nothing more. */
export interface SyntheticMessageEvent extends BaseMessageEvent {
  readonly platform: typeof SYNTHETIC_PLATFORM
}

declare module 'loopzero-gateway' {
  interface PlatformEventRegistry {
    synthetic: SyntheticMessageEvent
  }
}

/** The kind of a chat a synthetic message belongs to, as the gateway names it. */
export type SyntheticChatType = 'dm' | 'group' | 'thread'

/**
 * What one transcript entry records:
 * - `inbound`: a message injected as a sender;
 * - `sent`, `edited`: a message the bot sent, or a new text for one it sent;
 * - `reaction`: an emoji the bot put on a message;
 * - `typing`: the bot showed its typing indicator;
 * - `undelivered`: an injected message no handler took, or whose handler threw.
 */
export type SyntheticEntryKind =
  | 'inbound'
  | 'sent'
  | 'edited'
  | 'reaction'
  | 'typing'
  | 'undelivered'

/** An attachment the bot sent, without its bytes. */
export interface SyntheticAttachmentSummary {
  readonly kind: OutboundAttachment['kind']
  readonly mediaType: string
  readonly bytes: number
  readonly filename?: string
}

/** One thing that happened on the synthetic channel, in order. `seq` grows by one per entry. */
export interface SyntheticEntry {
  readonly seq: number
  readonly kind: SyntheticEntryKind
  /** Epoch milliseconds. */
  readonly at: number
  readonly chatId: string
  readonly chatType: SyntheticChatType
  /** The inbound message's id; the bot message's id (`sent`, `edited`); the message reacted to. */
  readonly messageId: string
  /** The sender of an `inbound` entry; the bot's user id for the bot's own entries. */
  readonly senderId: string
  readonly senderName?: string
  readonly text?: string
  readonly format?: OutboundMessage['format']
  readonly replyTo?: string
  readonly emoji?: string
  readonly attachments?: readonly SyntheticAttachmentSummary[]
  /** For `undelivered`: `no_handler` or `handler_threw`. */
  readonly reason?: 'no_handler' | 'handler_threw'
}

/** A message to inject as if `senderId` had written it in `chatId`. */
export interface SyntheticInbound {
  readonly chatId: string
  readonly senderId: string
  readonly text: string
  /** Default: `dm`. */
  readonly chatType?: SyntheticChatType
  readonly senderName?: string
  readonly topicId?: string
  readonly replyTo?: string
  /** Whether the bot was addressed (mentioned or replied to). Default: `true` in a DM, unset elsewhere. */
  readonly addressed?: boolean
  /** The message id. Default: `in-<seq>`. */
  readonly id?: string
}

/** What `inject` recorded, and the handler's outcome once it settles. */
export interface InjectedMessage {
  readonly messageId: string
  readonly seq: number
  /**
   * Settles when the adapter's handler call returns. A gateway runner may answer after that, so
   * wait for the bot's entries with `next` rather than on this.
   */
  readonly delivered: Promise<'ok' | 'no_handler' | 'handler_threw'>
}

/** Which entries `next` waits for. */
export interface SyntheticWaitQuery {
  /** Only entries whose `seq` is greater. */
  readonly after: number
  readonly chatId?: string
  readonly kinds?: readonly SyntheticEntryKind[]
  /** How long to wait for a first match; 0 answers at once. */
  readonly timeoutMs: number
  readonly signal?: AbortSignal
}

export interface SyntheticChannelOptions {
  /** The bot's user id in the transcript. Default: `bot`. */
  readonly botUserId?: string
  /** The most entries kept; older ones are dropped first. Default: 10000. */
  readonly maxEntries?: number
  /** Epoch milliseconds. Default: `Date.now`. */
  readonly now?: () => number
}

/** The synthetic chat platform and the API that drives it. */
export interface SyntheticChannel {
  /** The adapter a gateway runner connects; it implements the whole `BasePlatformAdapter` contract. */
  readonly adapter: SyntheticChannelAdapter
  /** A socket descriptor whose `create` returns `adapter`, for `createChannels` or a channel set. */
  readonly descriptor: ChannelDescriptor<SyntheticChannelAdapter>
  readonly botUserId: string
  /** Record `message` as inbound and deliver it to the subscribed handler. Throws on an invalid message. */
  inject(message: SyntheticInbound): InjectedMessage
  /** The entries kept, oldest first, optionally only those after `after` in one chat. */
  transcript(filter?: {
    readonly after?: number
    readonly chatId?: string
  }): readonly SyntheticEntry[]
  /** The `seq` of the newest entry; 0 when none was recorded. */
  lastSeq(): number
  /**
   * The entries after `query.after` that match, as soon as there is at least one, or `[]` once
   * `timeoutMs` passes or `signal` aborts.
   */
  next(query: SyntheticWaitQuery): Promise<readonly SyntheticEntry[]>
  /** The bot's messages in `chatId`, each with its latest text, in the order they were sent. */
  botMessages(chatId: string): readonly { readonly messageId: string; readonly text: string }[]
  /** Drop every entry; `seq` keeps growing, so a cursor taken before stays valid. */
  clear(): void
}

const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/
const SENDER_ID = CHAT_ID
const CHAT_TYPES: readonly SyntheticChatType[] = ['dm', 'group', 'thread']
const MAX_TEXT_CHARS = 32_768
const DEFAULT_MAX_ENTRIES = 10_000

type Recorder = (entry: Omit<SyntheticEntry, 'seq' | 'at'>) => SyntheticEntry

/**
 * The adapter of the synthetic channel: no network, everything it is asked to do is recorded. It
 * sends, edits (any message it sent), sends image and audio attachments, reacts and shows typing.
 */
export class SyntheticChannelAdapter extends BasePlatformAdapter {
  readonly platform = SYNTHETIC_PLATFORM
  override readonly supportsEdit: boolean = true
  override readonly supportsAttachments: boolean = true
  protected override readonly attachmentKinds: readonly OutboundAttachment['kind'][] = [
    'image',
    'audio',
  ]
  #connected = false
  #sentCount = 0
  readonly #sentIn = new Map<string, string>()
  readonly #chatTypes: Map<string, SyntheticChatType>

  /** @internal Built by `createSyntheticChannel`, which owns the transcript. */
  constructor(
    private readonly record: Recorder,
    private readonly botUserId: string,
    chatTypes: Map<string, SyntheticChatType>,
  ) {
    super()
    this.#chatTypes = chatTypes
  }

  get connected(): boolean {
    return this.#connected
  }

  connect(): Promise<boolean> {
    this.#connected = true
    return Promise.resolve(true)
  }

  disconnect(): Promise<void> {
    this.#connected = false
    return Promise.resolve()
  }

  onInbound(handler: (event: MessageEvent) => Promise<void>): () => void {
    return this.subscribe(handler)
  }

  deliver(event: MessageEvent): Promise<'ok' | 'no_handler' | 'handler_threw'> {
    return this.deliverInbound(event)
  }

  #refusal(out: OutboundMessage): SendResult | undefined {
    if (out.text.trim() === '' && (out.attachments?.length ?? 0) === 0)
      return { ok: false, error: { code: 'empty_text', message: 'the message has no text' } }
    if (!this.#connected)
      return {
        ok: false,
        error: { code: 'not_connected', message: 'the synthetic channel is not connected' },
      }
    if (!CHAT_ID.test(out.channel.id))
      return { ok: false, error: { code: 'invalid_channel', message: 'not a synthetic chat id' } }
    return undefined
  }

  sendMessage(out: OutboundMessage): Promise<SendResult> {
    const refused = this.#refusal(out)
    if (refused !== undefined) return Promise.resolve(refused)
    this.#sentCount += 1
    const messageId = `bot-${this.#sentCount}`
    this.#sentIn.set(messageId, out.channel.id)
    this.#chatTypes.set(out.channel.id, out.channel.type)
    this.record({
      kind: 'sent',
      chatId: out.channel.id,
      chatType: out.channel.type,
      messageId,
      senderId: this.botUserId,
      text: out.text,
      ...(out.format === undefined ? {} : { format: out.format }),
      ...(out.replyTo === undefined ? {} : { replyTo: out.replyTo }),
      ...(out.attachments === undefined || out.attachments.length === 0
        ? {}
        : { attachments: out.attachments.map(summarize) }),
    })
    return Promise.resolve({ ok: true, messageId })
  }

  override editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    const refused = this.#refusal(out)
    if (refused !== undefined) return Promise.resolve(refused)
    if ((out.attachments?.length ?? 0) > 0)
      return Promise.resolve({
        ok: false,
        error: { code: 'attachments_unsupported', message: 'an edit carries text only' },
      })
    if (this.#sentIn.get(messageId) !== out.channel.id)
      return Promise.resolve({
        ok: false,
        error: { code: 'invalid_message_id', message: 'the bot sent no such message in this chat' },
      })
    this.record({
      kind: 'edited',
      chatId: out.channel.id,
      chatType: out.channel.type,
      messageId,
      senderId: this.botUserId,
      text: out.text,
      ...(out.format === undefined ? {} : { format: out.format }),
    })
    return Promise.resolve({ ok: true, messageId })
  }

  override react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    if (!this.#connected)
      return Promise.resolve({
        ok: false,
        error: { code: 'not_connected', message: 'the synthetic channel is not connected' },
      })
    this.record({
      kind: 'reaction',
      chatId: channelId,
      chatType: this.#chatTypes.get(channelId) ?? 'dm',
      messageId,
      senderId: this.botUserId,
      emoji,
    })
    return Promise.resolve({ ok: true, messageId })
  }

  override startTyping(channelId: string): Promise<void> {
    this.record({
      kind: 'typing',
      chatId: channelId,
      chatType: this.#chatTypes.get(channelId) ?? 'dm',
      messageId: '',
      senderId: this.botUserId,
    })
    return Promise.resolve()
  }

  override stopTyping(): Promise<void> {
    return Promise.resolve()
  }
}

function summarize(attachment: OutboundAttachment): SyntheticAttachmentSummary {
  return {
    kind: attachment.kind,
    mediaType: attachment.mediaType,
    // A streamed file declares its size; the summary never reads the stream.
    bytes:
      attachment.data instanceof Uint8Array ? attachment.data.byteLength : attachment.data.size,
    ...(attachment.filename === undefined ? {} : { filename: attachment.filename }),
  }
}

/** Refuse an inbound message a real platform could not produce; the message names the field. */
function checkInbound(message: SyntheticInbound): void {
  const fail = (text: string): never => {
    throw new SyntheticChannelError('invalid_inbound', text)
  }
  // Typed for callers, but it can come from JSON over HTTP, so its shape is checked at run time.
  const given: unknown = message
  if (typeof given !== 'object' || given === null) fail('the inbound message must be an object')
  if (typeof message.chatId !== 'string' || !CHAT_ID.test(message.chatId))
    fail(
      'chatId must be 1 to 128 letters, digits, ".", "_", ":", "@" or "-", starting with a letter or digit',
    )
  if (typeof message.senderId !== 'string' || !SENDER_ID.test(message.senderId))
    fail(
      'senderId must be 1 to 128 letters, digits, ".", "_", ":", "@" or "-", starting with a letter or digit',
    )
  if (typeof message.text !== 'string' || message.text.trim() === '')
    fail('text must be a non-empty string')
  if (message.text.length > MAX_TEXT_CHARS)
    fail(`text must hold at most ${MAX_TEXT_CHARS} characters`)
  if (message.chatType !== undefined && !CHAT_TYPES.includes(message.chatType))
    fail('chatType must be dm, group or thread')
  for (const field of ['senderName', 'topicId', 'replyTo', 'id'] as const) {
    const value = message[field]
    if (value !== undefined && (typeof value !== 'string' || value === '' || value.length > 256))
      fail(`${field} must be a string of 1 to 256 characters`)
  }
  if (message.addressed !== undefined && typeof message.addressed !== 'boolean')
    fail('addressed must be true or false')
}

/**
 * A chat platform that lives in the process, for testing a bot without a real one.
 *
 * `adapter` is a complete gateway adapter: connect it through a `GatewayRunner` (or a channel set
 * built from `descriptor`) exactly as a real platform. The rest is the driver: `inject` writes a
 * message as any sender in any chat, and `transcript`, `next` and `botMessages` read what the bot
 * sent, edited, reacted and typed. Nothing leaves the process.
 *
 * @example
 * ```ts
 * const synthetic = createSyntheticChannel()
 * const runner = new GatewayRunner({ adapters: [synthetic.adapter], handler })
 * await runner.start()
 * const { seq } = synthetic.inject({ chatId: 'chat-1', senderId: 'alice', text: 'ping' })
 * const [reply] = await synthetic.next({ after: seq, chatId: 'chat-1', kinds: ['sent'], timeoutMs: 5000 })
 * ```
 */
export function createSyntheticChannel(options: SyntheticChannelOptions = {}): SyntheticChannel {
  const botUserId = options.botUserId ?? 'bot'
  if (!SENDER_ID.test(botUserId))
    throw new SyntheticChannelError(
      'invalid_option',
      'botUserId must be a valid synthetic sender id',
    )
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  if (!Number.isInteger(maxEntries) || maxEntries < 1)
    throw new SyntheticChannelError('invalid_option', 'maxEntries must be a positive integer')
  const now = options.now ?? Date.now
  let entries: SyntheticEntry[] = []
  let seq = 0
  const waiters = new Set<() => void>()
  const chatTypes = new Map<string, SyntheticChatType>()

  const record: Recorder = (entry) => {
    seq += 1
    const full = { ...entry, seq, at: now() } as SyntheticEntry
    entries.push(full)
    if (entries.length > maxEntries) entries = entries.slice(entries.length - maxEntries)
    for (const wake of [...waiters]) wake()
    return full
  }
  const adapter = new SyntheticChannelAdapter(record, botUserId, chatTypes)

  const matching = (query: Omit<SyntheticWaitQuery, 'timeoutMs' | 'signal'>): SyntheticEntry[] =>
    entries.filter(
      (entry) =>
        entry.seq > query.after &&
        (query.chatId === undefined || entry.chatId === query.chatId) &&
        (query.kinds === undefined || query.kinds.includes(entry.kind)),
    )

  return {
    adapter,
    botUserId,
    descriptor: {
      platform: SYNTHETIC_PLATFORM,
      transport: 'socket',
      config: [],
      // Every sender id is chosen by whoever drives the channel, who is trusted with the process.
      senderIdentity: 'authenticated',
      create: () => adapter,
    },
    inject(message) {
      checkInbound(message)
      const chatType = message.chatType ?? 'dm'
      chatTypes.set(message.chatId, chatType)
      const id = message.id ?? `in-${seq + 1}`
      const addressed = message.addressed ?? (chatType === 'dm' ? true : undefined)
      const entry = record({
        kind: 'inbound',
        chatId: message.chatId,
        chatType,
        messageId: id,
        senderId: message.senderId,
        text: message.text,
        ...(message.senderName === undefined ? {} : { senderName: message.senderName }),
        ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
      })
      const event: SyntheticMessageEvent = {
        id,
        platform: SYNTHETIC_PLATFORM,
        sender: {
          id: message.senderId,
          ...(message.senderName === undefined ? {} : { displayName: message.senderName }),
        },
        channel: {
          id: message.chatId,
          type: chatType,
          ...(message.topicId === undefined ? {} : { topicId: message.topicId }),
        },
        text: message.text,
        receivedAt: entry.at,
        ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
        ...(addressed === undefined ? {} : { addressed }),
      }
      const delivered = adapter.deliver(event).then((outcome) => {
        if (outcome !== 'ok')
          record({
            kind: 'undelivered',
            chatId: message.chatId,
            chatType,
            messageId: id,
            senderId: message.senderId,
            reason: outcome,
          })
        return outcome
      })
      return { messageId: id, seq: entry.seq, delivered }
    },
    transcript(filter = {}) {
      return matching({
        after: filter.after ?? 0,
        ...(filter.chatId === undefined ? {} : { chatId: filter.chatId }),
      })
    },
    lastSeq: () => seq,
    next(query) {
      const found = matching(query)
      if (found.length > 0 || query.timeoutMs <= 0 || query.signal?.aborted === true)
        return Promise.resolve(found)
      return new Promise((resolve) => {
        const done = (result: readonly SyntheticEntry[]): void => {
          clearTimeout(timer)
          waiters.delete(wake)
          query.signal?.removeEventListener('abort', aborted)
          resolve(result)
        }
        const wake = (): void => {
          const hits = matching(query)
          if (hits.length > 0) done(hits)
        }
        const aborted = (): void => {
          done([])
        }
        const timer = setTimeout(() => {
          done([])
        }, query.timeoutMs)
        waiters.add(wake)
        query.signal?.addEventListener('abort', aborted, { once: true })
      })
    },
    botMessages(chatId) {
      const latest = new Map<string, string>()
      for (const entry of entries) {
        if (entry.chatId !== chatId) continue
        if (entry.kind === 'sent' || entry.kind === 'edited')
          latest.set(entry.messageId, entry.text ?? '')
      }
      return [...latest].map(([messageId, text]) => ({ messageId, text }))
    },
    clear() {
      entries = []
    },
  }
}
