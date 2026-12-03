/**
 * Channel history for the chat scribe (OC-121): what was said in a shared channel before the host
 * started, read once at start, bounded, and never twice. A cursor per channel, kept in a file,
 * records the newest message the scribe took, so a restart reads only what came after it; a live
 * message moves the cursor too once its window is handed over.
 *
 * This module talks to no platform by itself: the host passes the platform's own client, the one
 * its chat adapter already holds (for Slack, the Bolt app `SlackAdapter.getApp()` exposes), so the
 * history adds no second connection and no second credential.
 */
/* eslint-disable security/detect-non-literal-fs-filename -- the state file is the one the host chose */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import {
  KnowledgeDocumentScribeError,
  type KnowledgeChatMessage,
  type KnowledgeChatScribe,
} from './knowledge-document-scribes.js'
import { KnowledgeScribeConfigError } from './knowledge-scribe.js'

/** One message of a channel's history, as a {@link ChatHistorySource} reads it. */
export interface ChatHistoryMessage {
  /** The platform's message id, which also orders the history (a Slack `ts`). */
  readonly messageId: string
  readonly author: string
  /** Epoch milliseconds. */
  readonly postedAt: number
  readonly text: string
}

/** One page of a channel's history, newest first, and where the next page starts. */
export interface ChatHistoryPage {
  readonly messages: readonly ChatHistoryMessage[]
  readonly nextCursor?: string
}

/** The history of a platform's channels, read through the platform's own client. */
export interface ChatHistorySource {
  /** The channels to read. */
  channels(): Promise<readonly string[]>
  /** One page of `channelId`, newest first, of the messages after `after` and before `before`. */
  page(
    channelId: string,
    range: {
      readonly after?: string
      readonly before?: string
      readonly cursor?: string
      readonly limit: number
    },
  ): Promise<ChatHistoryPage>
  /** Orders two message ids: negative when `a` came first. */
  compare(a: string, b: string): number
  /** The message id a message posted at `epochMs` would have, for `after` and `before`. */
  idAt(epochMs: number): string
}

/** A message of Slack's `conversations.history`, the fields read here. */
interface SlackHistoryItem {
  readonly ts?: string
  readonly user?: string
  readonly text?: string
  readonly subtype?: string
  readonly bot_id?: string
}

/**
 * The two Slack Web API methods the history reads, as Bolt's `app.client` offers them:
 * `conversations.history` (scopes `channels:history`, `groups:history`) and `users.conversations`
 * (scopes `channels:read`, `groups:read`), which lists the channels the bot is in.
 */
export interface SlackHistoryClient {
  readonly conversations: {
    history(args: {
      channel: string
      oldest?: string
      latest?: string
      cursor?: string
      limit?: number
    }): Promise<{
      readonly messages?: readonly SlackHistoryItem[]
      readonly has_more?: boolean
      readonly response_metadata?: { readonly next_cursor?: string }
    }>
  }
  readonly users: {
    conversations(args: {
      types?: string
      exclude_archived?: boolean
      limit?: number
      cursor?: string
    }): Promise<{
      readonly channels?: readonly { readonly id?: string }[]
      readonly response_metadata?: { readonly next_cursor?: string }
    }>
  }
}

export interface SlackChannelHistoryOptions {
  /** The bot's own user id: its messages are left out, as the live feed leaves them out. */
  readonly botUserId?: string
  /** Only these channels; absent or empty, every channel the bot is in. */
  readonly channels?: readonly string[]
}

/** Slack `ts` values in order: seconds, then the six-digit sequence after the dot. */
function compareSlackTs(a: string, b: string): number {
  const [aSeconds = '0', aRest = ''] = a.split('.')
  const [bSeconds = '0', bRest = ''] = b.split('.')
  const seconds = BigInt(aSeconds) - BigInt(bSeconds)
  if (seconds !== 0n) return seconds < 0n ? -1 : 1
  return aRest.padEnd(6, '0').localeCompare(bRest.padEnd(6, '0'))
}

/**
 * The history of Slack channels through `client` (`SlackAdapter.getApp()?.client`). A message the
 * live feed would not read is left out here too: one a bot posted, the bot's own, and any
 * subtype but `thread_broadcast` (joins, edits, topic changes).
 */
export function slackChannelHistory(
  client: SlackHistoryClient,
  options: SlackChannelHistoryOptions = {},
): ChatHistorySource {
  const kept = (
    item: SlackHistoryItem,
  ): item is Required<Pick<SlackHistoryItem, 'ts' | 'user' | 'text'>> & SlackHistoryItem =>
    typeof item.ts === 'string' &&
    typeof item.user === 'string' &&
    typeof item.text === 'string' &&
    item.bot_id === undefined &&
    item.user !== options.botUserId &&
    (item.subtype === undefined || item.subtype === 'thread_broadcast')
  return {
    channels: async () => {
      if (options.channels !== undefined && options.channels.length > 0)
        return [...options.channels]
      const ids: string[] = []
      let cursor: string | undefined
      do {
        const answer = await client.users.conversations({
          types: 'public_channel,private_channel',
          exclude_archived: true,
          limit: 200,
          ...(cursor === undefined ? {} : { cursor }),
        })
        for (const channel of answer.channels ?? [])
          if (typeof channel.id === 'string') ids.push(channel.id)
        const next = answer.response_metadata?.next_cursor
        cursor = next === undefined || next === '' ? undefined : next
      } while (cursor !== undefined)
      return ids
    },
    page: async (channelId, range) => {
      const answer = await client.conversations.history({
        channel: channelId,
        limit: range.limit,
        ...(range.after === undefined ? {} : { oldest: range.after }),
        ...(range.before === undefined ? {} : { latest: range.before }),
        ...(range.cursor === undefined ? {} : { cursor: range.cursor }),
      })
      const next = answer.response_metadata?.next_cursor
      return {
        messages: (answer.messages ?? []).filter(kept).map((item) => ({
          messageId: item.ts,
          author: item.user,
          postedAt: Math.round(Number(item.ts) * 1000),
          text: item.text,
        })),
        ...(answer.has_more === true && next !== undefined && next !== ''
          ? { nextCursor: next }
          : {}),
      }
    },
    compare: compareSlackTs,
    idAt: (epochMs) => (epochMs / 1000).toFixed(6),
  }
}

export interface CreateKnowledgeChatHistoryOptions {
  /** The platform the source reads, such as `slack`; it names the channels in the cursor file. */
  readonly platform: string
  readonly source: ChatHistorySource
  /** The chat scribe the history is handed to, the one the live messages go to. */
  readonly chat: Pick<KnowledgeChatScribe, 'observe' | 'onHandedOver'>
  /** A JSON file where the cursor of each channel is kept. Written with mode 0600. */
  readonly stateFile: string
  /** The most messages read of one channel at start, the newest ones. Default 200. */
  readonly maxMessagesPerChannel?: number
  /** On a channel with no cursor yet, read no message older than this. Default: no limit. */
  readonly maxAgeMs?: number
  /** Told of a channel that could not be read, and of a cursor that could not be saved. */
  readonly onError?: (error: unknown, channelId: string) => void
  /** Default `Date.now`. */
  readonly now?: () => number
}

/** What a backfill read of one channel. */
export interface ChannelBackfill {
  readonly channelId: string
  /** Messages handed to the chat scribe. */
  readonly read: number
  /** Whether older messages after the cursor were left unread, past `maxMessagesPerChannel`. */
  readonly truncated: boolean
}

export interface KnowledgeChatHistory {
  /**
   * Read every channel's history after its cursor and before now, at most
   * `maxMessagesPerChannel` per channel, and hand it to the chat scribe oldest first. A channel
   * that cannot be read goes to `onError` and the others are read. Rejects with
   * {@link KnowledgeDocumentScribeError} when the cursor file is not this module's.
   */
  backfill(): Promise<readonly ChannelBackfill[]>
  /** Wait for the cursor writes asked for so far. */
  settled(): Promise<void>
  /** Stop reading and stop following the chat scribe; a backfill running stops between pages. */
  stop(): void
}

const CURSORS_FORMAT = 'loopzero-chat-history-cursors-v1'
const DEFAULT_MAX_MESSAGES = 200
/** The largest page Slack recommends asking for. */
const PAGE_LIMIT = 200

/**
 * A channel history for the chat scribe. The cursor of a channel moves when a window holding its
 * messages is handed over and the scribe queued it (or found nothing in it): a window the scribe
 * refused for its budget or its queue leaves the cursor where it was, so the next start reads
 * those messages again. Messages are read up to the moment `backfill` starts; what comes later
 * reaches the scribe through the live feed. Throws {@link KnowledgeScribeConfigError} for a bound
 * that is not a positive integer.
 */
export function createKnowledgeChatHistory(
  options: CreateKnowledgeChatHistoryOptions,
): KnowledgeChatHistory {
  const maxMessages = options.maxMessagesPerChannel ?? DEFAULT_MAX_MESSAGES
  if (!Number.isInteger(maxMessages) || maxMessages < 1)
    throw new KnowledgeScribeConfigError('maxMessagesPerChannel', maxMessages)
  if (
    options.maxAgeMs !== undefined &&
    (!Number.isInteger(options.maxAgeMs) || options.maxAgeMs < 1)
  ) {
    throw new KnowledgeScribeConfigError('maxAgeMs', options.maxAgeMs)
  }
  const now = options.now ?? Date.now
  const { source, platform, stateFile } = options
  let cursors: Map<string, string> | undefined
  let writes: Promise<unknown> = Promise.resolve()
  let stopped = false
  // Read through a call: `stop()` sets it while a read awaits, which narrowing cannot see.
  const isStopped = (): boolean => stopped
  const keyOf = (channelId: string): string => `${platform}:${channelId}`
  const loaded = async (): Promise<Map<string, string>> => {
    cursors ??= await readCursors(stateFile)
    return cursors
  }
  const unfollow = options.chat.onHandedOver((messages, admission) => {
    if (admission !== 'queued' && admission !== 'empty') return
    const newest = new Map<string, string>()
    for (const message of messages) {
      if (message.platform !== platform) continue
      const held = newest.get(message.channelId)
      if (held === undefined || source.compare(held, message.messageId) < 0)
        newest.set(message.channelId, message.messageId)
    }
    for (const [channelId, messageId] of newest) {
      writes = writes
        .then(async () => {
          const map = await loaded()
          const held = map.get(keyOf(channelId))
          if (held !== undefined && source.compare(held, messageId) >= 0) return
          map.set(keyOf(channelId), messageId)
          await writeCursors(stateFile, map)
        })
        .catch((error: unknown) => {
          options.onError?.(error, channelId)
        })
    }
  })

  const readChannel = async (
    channelId: string,
    before: string,
    start: number,
  ): Promise<ChannelBackfill | undefined> => {
    const map = await loaded()
    const after =
      map.get(keyOf(channelId)) ??
      (options.maxAgeMs === undefined ? undefined : source.idAt(start - options.maxAgeMs))
    const collected: ChatHistoryMessage[] = []
    let cursor: string | undefined
    let truncated = false
    try {
      do {
        if (isStopped()) return undefined
        const page = await source.page(channelId, {
          ...(after === undefined ? {} : { after }),
          before,
          ...(cursor === undefined ? {} : { cursor }),
          limit: Math.min(PAGE_LIMIT, maxMessages - collected.length),
        })
        collected.push(...page.messages)
        cursor = page.nextCursor
        if (collected.length >= maxMessages) {
          truncated = cursor !== undefined || collected.length > maxMessages
          break
        }
      } while (cursor !== undefined)
    } catch (error) {
      options.onError?.(error, channelId)
      return undefined
    }
    const oldestFirst = collected
      .slice(0, maxMessages)
      .sort((a, b) => source.compare(a.messageId, b.messageId))
    for (const message of oldestFirst) {
      if (isStopped()) break
      options.chat.observe({ platform, channelId, ...message } satisfies KnowledgeChatMessage)
    }
    return { channelId, read: oldestFirst.length, truncated }
  }

  return {
    backfill: async () => {
      const start = now()
      const before = source.idAt(start)
      await loaded()
      let channels: readonly string[]
      try {
        channels = await source.channels()
      } catch (error) {
        options.onError?.(error, '*')
        return []
      }
      const report: ChannelBackfill[] = []
      for (const channelId of channels) {
        if (isStopped()) break
        const read = await readChannel(channelId, before, start)
        if (read !== undefined) report.push(read)
      }
      return report
    },
    settled: async () => {
      await writes
    },
    stop: () => {
      stopped = true
      unfollow()
    },
  }
}

async function readCursors(file: string): Promise<Map<string, string>> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw new KnowledgeDocumentScribeError(
      file,
      `cannot read the history cursor file: ${messageOf(error)}`,
      { cause: error },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new KnowledgeDocumentScribeError(file, 'the history cursor file is not JSON', {
      cause: error,
    })
  }
  const body = parsed as { format?: unknown; channels?: unknown } | null
  if (
    body?.format !== CURSORS_FORMAT ||
    typeof body.channels !== 'object' ||
    body.channels === null
  ) {
    throw new KnowledgeDocumentScribeError(
      file,
      `the history cursor file is not a ${CURSORS_FORMAT} file; move it away to start over`,
    )
  }
  const cursors = new Map<string, string>()
  for (const [key, value] of Object.entries(body.channels as Record<string, unknown>)) {
    if (typeof value !== 'string')
      throw new KnowledgeDocumentScribeError(file, `the cursor of ${key} is not a message id`)
    cursors.set(key, value)
  }
  return cursors
}

/** Write the cursor file whole, through a temporary file and a rename, so a crash never leaves half of it. */
async function writeCursors(file: string, cursors: ReadonlyMap<string, string>): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.${String(process.pid)}.tmp`
  const body = {
    format: CURSORS_FORMAT,
    channels: Object.fromEntries([...cursors].sort(([a], [b]) => a.localeCompare(b))),
  }
  await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, file)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
