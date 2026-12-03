import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { readSessionHistory, withCwdMutex } from 'loopzero-sdk'
import { forkTranscript, legacyTranscriptPath, transcriptPath } from 'loopzero-sdk/persistence'

import { HostError } from '../host-error.js'
import { type ConversationMessage, withRecordTimes } from './transcript-times.js'

/**
 * Where one session's transcript lives, in the terms an app already holds: the agent's
 * `local.sessionDir`, its `local.cwd`, and the agent id it was created with.
 */
export interface TranscriptLocation {
  readonly sessionDir: string
  readonly cwd: string
  readonly agentId: string
}

/** A conversation could not be read or forked. `code` says which case it is. */
export class ConversationError extends HostError {
  constructor(
    code: 'transcript_unreadable' | 'no_history' | 'target_exists',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'ConversationError'
  }
}

/**
 * The transcript file of `location`. A transcript written before the SDK named files by UUID keeps
 * its old name, and the SDK goes on appending to it, so that one wins when it exists.
 */
export function transcriptFileOf(location: TranscriptLocation): string {
  const legacy = legacyTranscriptPath(location.sessionDir, location.cwd, location.agentId)
  return existsSync(legacy)
    ? legacy
    : transcriptPath(location.sessionDir, location.cwd, location.agentId)
}

/**
 * Resolves once every send made so far to the SDK agent `agentId` in this process has finished,
 * its transcript records written. The SDK answers a turn before it writes the turn's records (the
 * write runs after `run.wait()` settles, under the agent's send lock), so a reader right after a
 * reply can miss the last exchange; this waits on that lock. A turn still running is waited for
 * too, so call it only when none is, or when waiting for it is what you want.
 *
 * The lock is the SDK's `withCwdMutex` under the key `agent-send:<agentId>` (SDK ADR D19), the one
 * `agent.dispose()` itself waits on. The SDK exports the mutex but not that key, so a change to the
 * key would make this resolve at once; the tests that fork and read right after a reply are what
 * would catch it.
 *
 * The mutex lives in the SDK module, so it is the agent's own copy of the SDK that holds the lock.
 * Where the app's `loopzero-sdk` resolves to another copy than this package's (two peer resolutions
 * in one tree), pass the app's `withCwdMutex` as `sendLock`.
 */
export function whenTranscriptWritten(
  agentId: string,
  sendLock: SendLock = withCwdMutex,
): Promise<void> {
  return sendLock(`agent-send:${agentId}`, () => Promise.resolve())
}

/** The SDK's `withCwdMutex`, from the copy of `loopzero-sdk` the app's agents run on. */
export type SendLock = <T>(key: string, fn: () => Promise<T>) => Promise<T>

/** How `readConversation` and `forkConversation` wait for a session's writes. */
export interface ConversationWriteOptions {
  /** The app's `withCwdMutex`; default this package's own (see `whenTranscriptWritten`). */
  readonly sendLock?: SendLock
}

/** How `readConversation` reads. */
export interface ReadConversationOptions extends ConversationWriteOptions {
  /** Wait for the session's sends to finish writing first (`whenTranscriptWritten`). Default: false. */
  readonly waitForWrites?: boolean
}

/**
 * The user and assistant messages of the session at `location`, oldest first, each with the time
 * its transcript record was written when that is known (`ConversationMessage`). A session that was
 * never written has none. A transcript that exists and cannot be read is a `ConversationError`
 * (`transcript_unreadable`), never an empty conversation.
 */
export async function readConversation(
  location: TranscriptLocation,
  options: ReadConversationOptions = {},
): Promise<readonly ConversationMessage[]> {
  if (options.waitForWrites === true)
    await whenTranscriptWritten(location.agentId, options.sendLock)
  const history = await readSessionHistory({
    sessionId: location.agentId,
    cwd: location.cwd,
    sessionDir: location.sessionDir,
  })
  if (history.state === 'unreadable') {
    throw new ConversationError(
      'transcript_unreadable',
      `the transcript of session ${location.agentId} cannot be read: ${history.reason ?? 'unknown reason'}`,
    )
  }
  return withRecordTimes(history.messages, transcriptFileOf(location))
}

/** What `forkConversation` wrote. */
export interface ForkedConversation {
  /** The new transcript file. */
  readonly file: string
  /** The messages the fork starts with. */
  readonly messages: number
}

/**
 * Start the session at `to` with a copy of the conversation at `from`, once the sends made to
 * `from` so far have written their records (`whenTranscriptWritten`). The source is only read, so
 * the original conversation stays as it was; an agent opened at `to` afterwards resumes the copied
 * history and appends to its own file. A source with no message is `no_history`, and a target that
 * already has a transcript is `target_exists`: a fork never writes over a conversation.
 */
export async function forkConversation(
  from: TranscriptLocation,
  to: TranscriptLocation,
  options: ConversationWriteOptions = {},
): Promise<ForkedConversation> {
  const messages = await readConversation(from, { ...options, waitForWrites: true })
  if (messages.length === 0) {
    throw new ConversationError('no_history', `session ${from.agentId} has no message to fork yet`)
  }
  const source = transcriptFileOf(from)
  const target = transcriptFileOf(to)
  if (existsSync(target)) {
    throw new ConversationError(
      'target_exists',
      `session ${to.agentId} already has a transcript at ${target}; a fork never writes over one`,
    )
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  try {
    forkTranscript(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new ConversationError(
        'target_exists',
        `session ${to.agentId} got a transcript at ${target} while it was being forked`,
        { cause: error },
      )
    }
    throw error
  }
  return { file: target, messages: messages.length }
}
