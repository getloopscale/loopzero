import { readFile } from 'node:fs/promises'

import type { SessionMessage } from 'loopzero-sdk'

/**
 * A session message with the time its transcript record was written, when that is known. The SDK
 * stamps every record it appends (`timestamp`, ISO 8601) and writes a turn's records once the turn
 * has answered, so a user message carries the time its turn was written, a moment after the
 * answer, and not the time it arrived. `timestamp` is absent where the record has none, such as a
 * transcript imported from elsewhere, or where the records could not be matched to the messages.
 */
export type ConversationMessage = SessionMessage & { readonly timestamp?: string }

/** The fields of a transcript record this module reads. */
interface TranscriptRecordTimes {
  readonly type: string
  readonly uuid: string
  readonly parentUuid: string | null
  readonly sessionId?: string
  readonly timestamp?: string
}

function recordOf(line: string): TranscriptRecordTimes | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    // A torn or foreign line: the SDK's own reader skips it too, so it holds no message here.
    return undefined
  }
  const record = parsed as Partial<TranscriptRecordTimes> | null
  if (typeof record !== 'object' || record === null) return undefined
  if (typeof record.type !== 'string' || typeof record.uuid !== 'string') return undefined
  const parentUuid = typeof record.parentUuid === 'string' ? record.parentUuid : null
  return {
    type: record.type,
    uuid: record.uuid,
    parentUuid,
    ...(typeof record.sessionId === 'string' ? { sessionId: record.sessionId } : {}),
    ...(typeof record.timestamp === 'string' ? { timestamp: record.timestamp } : {}),
  }
}

/** A valid ISO 8601 time, as written; anything else is no time. */
const validTime = (value: string | undefined): string | undefined =>
  value !== undefined && !Number.isNaN(Date.parse(value)) ? value : undefined

/**
 * The user and assistant records of the transcript's active branch, oldest first: the same walk the
 * SDK's reader makes (one record per uuid, the earliest session's copy winning; the last record no
 * other names as its parent is the leaf; parents followed back to the root).
 */
function activeBranch(records: readonly TranscriptRecordTimes[]): TranscriptRecordTimes[] {
  const firstTime = new Map<string, string>()
  for (const record of records) {
    const session = record.sessionId ?? ''
    const held = firstTime.get(session)
    const time = record.timestamp ?? ''
    if (held === undefined || time < held) firstTime.set(session, time)
  }
  const byUuid = new Map<string, TranscriptRecordTimes>()
  for (const record of records) {
    const held = byUuid.get(record.uuid)
    if (
      held === undefined ||
      (firstTime.get(record.sessionId ?? '') ?? '') < (firstTime.get(held.sessionId ?? '') ?? '')
    ) {
      byUuid.set(record.uuid, record)
    }
  }
  const parents = new Set<string>()
  for (const record of byUuid.values())
    if (record.parentUuid !== null) parents.add(record.parentUuid)
  let leaf: TranscriptRecordTimes | undefined
  for (const record of records) {
    if (byUuid.get(record.uuid) === record && !parents.has(record.uuid)) leaf = record
  }
  const chain: TranscriptRecordTimes[] = []
  const seen = new Set<string>()
  let current = leaf
  while (current !== undefined && !seen.has(current.uuid)) {
    seen.add(current.uuid)
    chain.push(current)
    current = current.parentUuid === null ? undefined : byUuid.get(current.parentUuid)
  }
  // The walk went from the leaf back to the root; the conversation reads the other way.
  chain.reverse()
  return chain.filter((record) => record.type === 'user' || record.type === 'assistant')
}

/**
 * `messages` (as the SDK read them from `file`) with each one's record time. The records of the
 * active branch are matched to the messages one by one; when their count or their roles do not
 * line up, no message gets a time rather than a wrong one. A file that cannot be read now gives no
 * times either: the messages were read a moment ago, and their times are an addition, not the read.
 */
export async function withRecordTimes(
  messages: readonly SessionMessage[],
  file: string,
): Promise<readonly ConversationMessage[]> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return messages
    throw error
  }
  const records = raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(recordOf)
    .filter((record) => record !== undefined)
  const branch = activeBranch(records)
  const lined =
    branch.length === messages.length &&
    branch.every((record, index) => record.type === messages[index]?.role)
  if (!lined) return messages
  return messages.map((message, index) => {
    const timestamp = validTime(branch[index]?.timestamp)
    return timestamp === undefined ? message : { ...message, timestamp }
  })
}
