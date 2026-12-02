// A local delivery target for scheduled jobs: a bounded, durable list in one file that an agent
// reads back with `read_schedule_inbox`, so a host with no chat platform can still schedule.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { type CustomTool, Tool } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { z } from 'zod'

import type { DeliverPort } from './scheduler.js'

/** The platform name a job gives to deliver to the inbox; its channel id is free text (a label). */
export const SCHEDULE_INBOX_PLATFORM = 'inbox'

/** How many messages an inbox keeps unless told otherwise; the oldest are dropped past it. */
export const SCHEDULE_INBOX_LIMIT = 100

/** How many of the newest messages `read_schedule_inbox` returns when the model names no limit. */
const DEFAULT_READ_COUNT = 20

/** One stored answer. */
export interface ScheduleInboxMessage {
  /** When it was stored, in epoch milliseconds. */
  readonly at: number
  /** The label the job gave as its channel id. */
  readonly channelId: string
  /** The answer, already masked. */
  readonly text: string
}

/** Why an inbox operation failed. Stable, machine-readable. */
export type ScheduleInboxErrorCode = 'SCHEDULE_INBOX_UNREADABLE' | 'SCHEDULE_INBOX_WRITE_FAILED'

/**
 * The inbox file cannot be read (unreadable or not a JSON list) or a message cannot be written.
 * `file` names the inbox; `cause` holds the file system or parse error. Not retryable: the same
 * file fails the same way until someone repairs it.
 */
export class ScheduleInboxError extends LoopZeroAgentError {
  override readonly name = 'ScheduleInboxError'
  declare readonly code: ScheduleInboxErrorCode

  constructor(
    code: ScheduleInboxErrorCode,
    readonly file: string,
    detail: string,
    options: { cause?: unknown } = {},
  ) {
    super(`schedule inbox ${file}: ${detail}`, { code, isRetryable: false, cause: options.cause })
  }
}

/** How a {@link ScheduleInbox} treats what it stores. */
export interface ScheduleInboxOptions {
  /** Applied to each text before it is written, such as a secret mask. Default: unchanged. */
  readonly mask?: (text: string) => string
  /** How many messages the file keeps. Default: {@link SCHEDULE_INBOX_LIMIT}. */
  readonly limit?: number
}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * A bounded list of scheduled answers in one JSON file. Writes are serialized and atomic (a temp
 * file renamed over the old one), the directory is created with mode 0700 and the file with 0600.
 * A file that cannot be read is never overwritten.
 */
export class ScheduleInbox {
  private tail: Promise<unknown> = Promise.resolve()
  private readonly mask: (text: string) => string
  private readonly limit: number

  constructor(
    readonly file: string,
    options: ScheduleInboxOptions = {},
  ) {
    this.mask = options.mask ?? ((text) => text)
    this.limit = options.limit ?? SCHEDULE_INBOX_LIMIT
  }

  /**
   * The stored messages, oldest first. A missing file is an empty inbox; an unreadable file, or one
   * that is not a JSON list, throws {@link ScheduleInboxError} (`SCHEDULE_INBOX_UNREADABLE`).
   */
  list(): ScheduleInboxMessage[] {
    let raw: string
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the host names the file
      raw = readFileSync(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new ScheduleInboxError('SCHEDULE_INBOX_UNREADABLE', this.file, describeError(error), {
        cause: error,
      })
    }
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch (error) {
      throw new ScheduleInboxError('SCHEDULE_INBOX_UNREADABLE', this.file, describeError(error), {
        cause: error,
      })
    }
    if (!Array.isArray(data)) {
      throw new ScheduleInboxError('SCHEDULE_INBOX_UNREADABLE', this.file, 'the file is not a list')
    }
    return data as ScheduleInboxMessage[]
  }

  /**
   * Append one masked message and drop the oldest past the limit. Rejects with
   * {@link ScheduleInboxError}: `SCHEDULE_INBOX_UNREADABLE` when the stored messages cannot be read
   * (they are left untouched), `SCHEDULE_INBOX_WRITE_FAILED` when the write fails.
   */
  add(channelId: string, text: string): Promise<void> {
    const run = this.tail.then(() => {
      const messages = [...this.list(), { at: Date.now(), channelId, text: this.mask(text) }]
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the host names the file
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
        const temp = `${this.file}.tmp`
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- beside the host's file
        writeFileSync(temp, JSON.stringify(messages.slice(-this.limit)), { mode: 0o600 })
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- beside the host's file
        renameSync(temp, this.file)
      } catch (error) {
        throw new ScheduleInboxError(
          'SCHEDULE_INBOX_WRITE_FAILED',
          this.file,
          describeError(error),
          {
            cause: error,
          },
        )
      }
    })
    // The chain only orders the writes; this call's own failure reaches its caller through `run`.
    this.tail = run.catch(() => undefined)
    return run
  }
}

/**
 * `read_schedule_inbox` over `inbox`: the stored messages, newest last, optionally only those sent
 * to one label. An inbox that cannot be read is answered as `{ error, messages: [] }` for the model.
 */
export function createScheduleInboxTool(
  inbox: ScheduleInbox,
  options: { limit?: number } = {},
): CustomTool {
  const limit = options.limit ?? SCHEDULE_INBOX_LIMIT
  const inputSchema = z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(limit)
      .optional()
      .describe('How many of the newest messages to return.'),
    channelId: z.string().min(1).optional().describe('Only the messages sent to this label.'),
  })
  const handle = (raw: unknown): Promise<string> => {
    const { limit: count, channelId } = inputSchema.parse(raw)
    let stored: ScheduleInboxMessage[]
    try {
      stored = inbox.list()
    } catch (error) {
      if (!(error instanceof ScheduleInboxError)) throw error
      return Promise.resolve(
        JSON.stringify({ error: 'the schedule inbox cannot be read', messages: [] }),
      )
    }
    const all = stored.filter(
      (message) => channelId === undefined || message.channelId === channelId,
    )
    return Promise.resolve(JSON.stringify({ messages: all.slice(-(count ?? DEFAULT_READ_COUNT)) }))
  }
  return Tool.create({
    name: 'read_schedule_inbox',
    description:
      `Read the answers of scheduled jobs whose platform is "${SCHEDULE_INBOX_PLATFORM}" (kept locally, the last ${String(limit)}). ` +
      'Returns JSON: { messages: [{ at, channelId, text }] }.',
    inputSchema,
    handler: handle,
  })
}

/**
 * The inbox as a target of `createScheduleTools`: described to the model as local storage, with a
 * free label for its channel id.
 */
export const SCHEDULE_INBOX_TARGET = {
  name: SCHEDULE_INBOX_PLATFORM,
  description:
    'local, not a chat: the answer is stored in the instance and read back with read_schedule_inbox, so a user with no chat platform (web only) can use it',
  channelIdHint: 'a free label you choose, such as "main"; do not ask the user for an id',
} as const

/**
 * A `DeliverPort` that stores answers for the `inbox` platform in `inbox` and hands every other
 * target to `deliver`. A failed store is reported as `{ ok: false, error: { code:
 * 'inbox_write_failed' } }`, and the typed error is passed to `onError` so the host can log its
 * cause.
 */
export function withScheduleInbox(
  deliver: DeliverPort,
  inbox: ScheduleInbox,
  options: { onError?: (error: ScheduleInboxError) => void } = {},
): DeliverPort {
  return async (target, text) => {
    if (target.platform !== SCHEDULE_INBOX_PLATFORM) return deliver(target, text)
    try {
      await inbox.add(target.channelId, text)
      return { ok: true }
    } catch (error) {
      if (!(error instanceof ScheduleInboxError)) throw error
      options.onError?.(error)
      return { ok: false, error: { code: 'inbox_write_failed' } }
    }
  }
}
