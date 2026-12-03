/**
 * Document scribes (OC-121): the knowledge store learns from what the owner receives, not only from
 * what the owner says. Three feeds hand documents to a {@link KnowledgeScribe}, which reads them in
 * the background within its daily budget:
 *
 * - mail: {@link knowledgeMailInput} turns one received mail into a batch of one document, its
 *   records sourced `mail` (Message-ID, sender, subject, received time);
 * - chat channels: {@link createKnowledgeChatScribe} gathers the messages of each shared channel
 *   (Slack and the like) into windows, handed over when a window is full or the channel goes quiet,
 *   each record sourced `chat` with the one message its excerpt is in;
 * - meeting notes: {@link createMeetingNotesScribe} watches a folder for plain-text and Markdown
 *   transcripts and hands over each new or changed file, its records sourced `meeting-notes`.
 *
 * Everything a document scribe reads was written by someone other than the owner, so it is
 * untrusted: the extractor frames it as data, takes no instruction from it, never lets it replace a
 * stored fact, and automatic recall only points at its records by id, never injects their words.
 *
 * This module reads no mailbox and talks to no chat platform: the host hands it what its own
 * channels already received (a gateway's inbound mail or Slack event), so the scribe adds no second
 * connection and no second credential.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   the paths read are files under the folder the host chose to watch, and the state file it chose */
import type { Stats } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'node:path'

import type { KnowledgeDocument, KnowledgeDocumentExtractionInput } from './knowledge-extractor.js'
import {
  KnowledgeScribeConfigError,
  type KnowledgeScribe,
  type ScribeAdmission,
} from './knowledge-scribe.js'
import { KnowledgeError, KnowledgeInputError } from './knowledge-types.js'

/** A document scribe cannot do its work: a folder it cannot read, a state file it cannot use. */
export class KnowledgeDocumentScribeError extends KnowledgeError {
  override readonly name = 'KnowledgeDocumentScribeError'
  /** The folder or file concerned. */
  readonly path: string

  constructor(path: string, detail: string, options: { cause?: unknown } = {}) {
    super(`${path}: ${detail}`, {
      code: 'KNOWLEDGE_DOCUMENT_SCRIBE',
      isRetryable: false,
      ...options,
    })
    this.path = path
  }
}

// ---------------------------------------------------------------------------------------------
// Mail

/** One received mail, as the host's mail channel read it. */
export interface KnowledgeMail {
  /** The Message-ID, without angle brackets. */
  readonly messageId: string
  /** The sender's address. */
  readonly from: string
  readonly fromName?: string
  readonly subject?: string
  /** Epoch milliseconds. */
  readonly receivedAt: number
  /** The plain-text body. */
  readonly text: string
}

/**
 * The batch the scribe reads for one mail: one document holding the sender, the subject and the
 * body, so an excerpt may come from any of them. Its id is `mail:<message id>`. Throws
 * {@link KnowledgeInputError} for a mail without a Message-ID or a sender.
 */
export function knowledgeMailInput(mail: KnowledgeMail): KnowledgeDocumentExtractionInput {
  const messageId = mail.messageId.trim()
  const from = mail.from.trim()
  if (messageId === '') throw new KnowledgeInputError('a mail needs its Message-ID')
  if (from === '') throw new KnowledgeInputError(`mail ${messageId} has no sender`)
  const subject = mail.subject?.trim() ?? ''
  const name = mail.fromName?.trim() ?? ''
  const sender = name === '' ? from : `${name} <${from}>`
  const header = [`From: ${sender}`, ...(subject === '' ? [] : [`Subject: ${subject}`])]
  const body = mail.text.trim()
  return {
    conversationId: `mail:${messageId}`,
    documents: [
      {
        origin: {
          kind: 'mail',
          messageId,
          from,
          ...(subject === '' ? {} : { subject }),
          receivedAt: mail.receivedAt,
        },
        // A mail with no body still has nothing to learn from: the header alone is not read.
        text: body === '' ? '' : `${header.join('\n')}\n\n${body}`,
      },
    ],
  }
}

// ---------------------------------------------------------------------------------------------
// Chat channels

/** One message of a shared chat channel, as the host's chat adapter received it. */
export interface KnowledgeChatMessage {
  /** The platform, such as `slack`. */
  readonly platform: string
  readonly channelId: string
  /** The platform's message id (a Slack `ts`). */
  readonly messageId: string
  /** The platform's id of the author. */
  readonly author: string
  /** Epoch milliseconds. */
  readonly postedAt: number
  readonly text: string
}

export interface CreateKnowledgeChatScribeOptions {
  /** The scribe the windows go to. */
  readonly scribe: Pick<KnowledgeScribe, 'observe'>
  /** Messages one window holds at most; a full window is handed over at once. Default 20. */
  readonly maxMessages?: number
  /** Characters one window holds at most; a window that reaches it is handed over at once. Default 8 000. */
  readonly maxChars?: number
  /** How long a channel stays quiet before its window is handed over, in milliseconds. Default 600 000 (10 minutes). */
  readonly idleMs?: number
  /** Told what the scribe answered for every window handed over. */
  readonly onAdmission?: (admission: ScribeAdmission, batchId: string) => void
}

export interface KnowledgeChatScribe {
  /** Add one message to its channel's window. A message with no text is ignored. */
  observe(message: KnowledgeChatMessage): void
  /** Hand every open window to the scribe now. */
  flush(): void
  /** Messages waiting in open windows. */
  pending(): number
  /** Hand every open window over and stop the idle timers; later messages are refused. */
  close(): void
  /**
   * Be told of every window handed over: its messages, oldest first, and what the scribe answered.
   * What a channel history keeps its cursor with (`createKnowledgeChatHistory`). Returns the
   * function that stops telling. A listener must not throw: it runs in the idle timer too, where a
   * throw is uncaught.
   */
  onHandedOver(listener: ChatHandOverListener): () => void
}

/** Told of one window handed over to the scribe; see {@link KnowledgeChatScribe.onHandedOver}. */
export type ChatHandOverListener = (
  messages: readonly KnowledgeChatMessage[],
  admission: ScribeAdmission,
) => void

const DEFAULT_CHAT_MAX_MESSAGES = 20
const DEFAULT_CHAT_MAX_CHARS = 8_000
const DEFAULT_CHAT_IDLE_MS = 600_000

interface ChatWindow {
  readonly messages: KnowledgeChatMessage[]
  chars: number
  timer?: ReturnType<typeof setTimeout>
}

/**
 * Windows of chat channel messages for the scribe: one per channel, handed over when it holds
 * `maxMessages` messages or `maxChars` characters, or when the channel has been quiet for
 * `idleMs`. One window is one extraction, so a busy channel costs one model call per window, not
 * one per message. Throws {@link KnowledgeScribeConfigError} for a bound that is not a positive
 * integer.
 */
export function createKnowledgeChatScribe(
  options: CreateKnowledgeChatScribeOptions,
): KnowledgeChatScribe {
  const maxMessages = positive('maxMessages', options.maxMessages ?? DEFAULT_CHAT_MAX_MESSAGES)
  const maxChars = positive('maxChars', options.maxChars ?? DEFAULT_CHAT_MAX_CHARS)
  const idleMs = positive('idleMs', options.idleMs ?? DEFAULT_CHAT_IDLE_MS)
  const windows = new Map<string, ChatWindow>()
  const listeners = new Set<ChatHandOverListener>()
  let closed = false

  const handOver = (key: string): void => {
    const window = windows.get(key)
    if (window === undefined) return
    windows.delete(key)
    clearTimeout(window.timer)
    if (window.messages.length === 0) return
    const first = window.messages[0]
    const batchId = `chat:${first.platform}:${first.channelId}:${first.messageId}`
    const documents: KnowledgeDocument[] = window.messages.map((message) => ({
      origin: {
        kind: 'chat',
        platform: message.platform,
        channelId: message.channelId,
        messageId: message.messageId,
        author: message.author,
        postedAt: message.postedAt,
      },
      text: message.text,
    }))
    const admission = options.scribe.observe({ conversationId: batchId, documents })
    options.onAdmission?.(admission, batchId)
    for (const listener of listeners) listener(window.messages, admission)
  }

  return {
    observe: (message) => {
      if (closed) {
        throw new KnowledgeInputError('the chat scribe is closed; it takes no more messages')
      }
      const text = message.text.trim()
      if (text === '') return
      for (const field of ['platform', 'channelId', 'messageId', 'author'] as const) {
        if (message[field].trim() === '')
          throw new KnowledgeInputError(`a chat message needs its ${field}`)
      }
      const key = `${message.platform}\u0000${message.channelId}`
      const window = windows.get(key) ?? { messages: [], chars: 0 }
      windows.set(key, window)
      window.messages.push({ ...message, text })
      window.chars += text.length
      clearTimeout(window.timer)
      if (window.messages.length >= maxMessages || window.chars >= maxChars) {
        handOver(key)
        return
      }
      window.timer = setTimeout(() => {
        handOver(key)
      }, idleMs)
      window.timer.unref()
    },
    flush: () => {
      for (const key of [...windows.keys()]) handOver(key)
    },
    pending: () => [...windows.values()].reduce((sum, w) => sum + w.messages.length, 0),
    close: () => {
      for (const key of [...windows.keys()]) handOver(key)
      closed = true
    },
    onHandedOver: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Meeting notes

export interface CreateMeetingNotesScribeOptions {
  /** The folder transcripts are dropped in; read with its subfolders, up to three levels down. */
  readonly directory: string
  /**
   * A JSON file where the scribe keeps which files it already handed over (path, size and SHA-256),
   * so a restart does not read them again. Written with mode 0600.
   */
  readonly stateFile: string
  readonly scribe: Pick<KnowledgeScribe, 'observe'>
  /** A file larger than this, in bytes, is not read. Default 512 KiB. */
  readonly maxFileBytes?: number
  /** Every failed scan run by {@link MeetingNotesScribe.start}; the next scan runs all the same. */
  readonly onError: (error: unknown) => void
  /** Told what the scribe answered for every file handed over. */
  readonly onAdmission?: (admission: ScribeAdmission, path: string) => void
}

/** What one scan found. Paths are relative to the watched folder. */
export interface MeetingNotesScan {
  /** Handed to the scribe and queued. */
  readonly queued: readonly string[]
  /** Already handed over as they are now. */
  readonly unchanged: readonly string[]
  /** Not handed over, with why: the scribe's refusal (tried again on the next scan) or `too_large`. */
  readonly refused: readonly { readonly path: string; readonly reason: string }[]
}

export interface MeetingNotesScribe {
  /** Look at the folder once and hand every new or changed transcript to the scribe. */
  scan(): Promise<MeetingNotesScan>
  /** Scan now and then every `intervalMs`, one scan at a time; failures go to `onError`. */
  start(intervalMs: number): void
  /** Stop the scans, waiting for one that is running. */
  stop(): Promise<void>
}

/** The extensions read as transcripts. */
export const MEETING_NOTES_EXTENSIONS = ['.md', '.markdown', '.txt'] as const

const DEFAULT_MAX_NOTES_BYTES = 512 * 1024
const MAX_NOTES_DEPTH = 3
const NOTES_STATE_FORMAT = 'loopzero-meeting-notes-seen-v1'

interface SeenFile {
  readonly sha256: string
  readonly size: number
}

/**
 * A scribe over a folder of meeting transcripts. A file is handed over when it is new or its
 * content changed since it was last handed over; one the scribe refused (its budget is used up, its
 * queue is full) is tried again on the next scan. Hidden files and folders, symbolic links and
 * files of other extensions are left alone. Throws {@link KnowledgeScribeConfigError} for a bad
 * bound; a scan rejects with {@link KnowledgeDocumentScribeError} when the folder cannot be read or
 * the state file is not the scribe's.
 */
export function createMeetingNotesScribe(
  options: CreateMeetingNotesScribeOptions,
): MeetingNotesScribe {
  const maxFileBytes = positive('maxFileBytes', options.maxFileBytes ?? DEFAULT_MAX_NOTES_BYTES)
  const { directory, stateFile } = options
  let timer: ReturnType<typeof setInterval> | undefined
  let running: Promise<unknown> = Promise.resolve()

  const scan = async (): Promise<MeetingNotesScan> => {
    const seen = await readSeen(stateFile)
    const files = await transcriptsUnder(directory)
    const queued: string[] = []
    const unchanged: string[] = []
    const refused: { path: string; reason: string }[] = []
    let changed = false
    for (const file of files) {
      const path = relative(directory, file).split(sep).join('/')
      const read = await transcriptAt(file, maxFileBytes)
      // Deleted after the listing: there is nothing left to hand over, and the next scan agrees.
      if (read === undefined) continue
      const { info, bytes } = read
      if (bytes === undefined) {
        refused.push({ path, reason: 'too_large' })
        continue
      }
      const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
      if (seen.get(path)?.sha256 === sha256) {
        unchanged.push(path)
        continue
      }
      const text = bytes.toString('utf8')
      const title = titleOf(text) ?? basename(file, extname(file))
      const admission = options.scribe.observe({
        conversationId: `meeting-notes:${path}`,
        documents: [
          { origin: { kind: 'meeting-notes', path, title, modifiedAt: info.mtimeMs }, text },
        ],
      })
      options.onAdmission?.(admission, path)
      if (admission === 'queued' || admission === 'empty') {
        seen.set(path, { sha256, size: info.size })
        changed = true
        if (admission === 'queued') queued.push(path)
        else unchanged.push(path)
      } else {
        refused.push({ path, reason: admission })
      }
    }
    if (changed) await writeSeen(stateFile, seen)
    return { queued, unchanged, refused }
  }

  const tick = (): void => {
    running = running.then(() =>
      scan().then(
        () => undefined,
        (error: unknown) => {
          options.onError(error)
        },
      ),
    )
  }

  return {
    scan: () => {
      const result = running.then(() => scan())
      running = result.catch(() => undefined)
      return result
    },
    start: (intervalMs) => {
      positive('intervalMs', intervalMs)
      if (timer !== undefined) return
      tick()
      timer = setInterval(tick, intervalMs)
      timer.unref()
    },
    stop: async () => {
      clearInterval(timer)
      timer = undefined
      await running.catch(() => undefined)
    },
  }
}

/**
 * The size and, within `maxFileBytes`, the bytes of a listed transcript; `undefined` when it was
 * deleted after the listing. Any other failure is a {@link KnowledgeDocumentScribeError}.
 */
async function transcriptAt(
  file: string,
  maxFileBytes: number,
): Promise<{ info: Stats; bytes: Buffer<ArrayBuffer> | undefined } | undefined> {
  try {
    const info = await lstat(file)
    if (info.size > maxFileBytes) return { info, bytes: undefined }
    return { info, bytes: await readFile(file) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new KnowledgeDocumentScribeError(
      file,
      `the transcript cannot be read: ${messageOf(error)}`,
      { cause: error },
    )
  }
}

/** The first Markdown heading, as the transcript's title. */
function titleOf(text: string): string | undefined {
  for (const line of text.split('\n')) {
    if (!line.startsWith('#')) continue
    const heading = line.replace(/^#+/, '').trim()
    if (heading !== '') return heading.slice(0, 200)
  }
  return undefined
}

/** Every transcript file under `root`, sorted, skipping hidden entries and symbolic links. */
async function transcriptsUnder(root: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (folder: string, depth: number): Promise<void> => {
    let entries
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch (error) {
      throw new KnowledgeDocumentScribeError(
        folder,
        `the meeting notes folder cannot be read: ${messageOf(error)}`,
        { cause: error },
      )
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const path = join(folder, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_NOTES_DEPTH) await walk(path, depth + 1)
      } else if (
        entry.isFile() &&
        (MEETING_NOTES_EXTENSIONS as readonly string[]).includes(extname(entry.name).toLowerCase())
      ) {
        found.push(path)
      }
    }
  }
  await walk(root, 0)
  return found.sort((a, b) => a.localeCompare(b))
}

async function readSeen(file: string): Promise<Map<string, SeenFile>> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw new KnowledgeDocumentScribeError(
      file,
      `cannot read the state file: ${messageOf(error)}`,
      {
        cause: error,
      },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new KnowledgeDocumentScribeError(file, 'the state file is not JSON', { cause: error })
  }
  const record = parsed as { format?: unknown; files?: unknown }
  if (
    record.format !== NOTES_STATE_FORMAT ||
    typeof record.files !== 'object' ||
    record.files === null
  ) {
    throw new KnowledgeDocumentScribeError(
      file,
      `the state file is not a ${NOTES_STATE_FORMAT} file; move it away to start over`,
    )
  }
  const seen = new Map<string, SeenFile>()
  for (const [path, value] of Object.entries(record.files as Record<string, unknown>)) {
    const entry = value as Partial<SeenFile> | null
    if (typeof entry?.sha256 !== 'string' || typeof entry.size !== 'number') {
      throw new KnowledgeDocumentScribeError(
        file,
        `the state file's entry for ${path} is malformed`,
      )
    }
    seen.set(path, { sha256: entry.sha256, size: entry.size })
  }
  return seen
}

/** Write the state file whole, through a temporary file and a rename, so a crash never leaves half of it. */
async function writeSeen(file: string, seen: ReadonlyMap<string, SeenFile>): Promise<void> {
  const temporary = `${file}.${String(process.pid)}.tmp`
  const body = { format: NOTES_STATE_FORMAT, files: Object.fromEntries(seen) }
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
  } catch (error) {
    throw new KnowledgeDocumentScribeError(
      file,
      `the state file cannot be written: ${messageOf(error)}`,
      { cause: error },
    )
  }
}

function positive(field: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) throw new KnowledgeScribeConfigError(field, value)
  return value
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
