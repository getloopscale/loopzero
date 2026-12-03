import { HostError } from '../host-error.js'

/** A page of the tail: the lines after the cursor asked for, and the cursor to ask with next. */
export interface LogTailPage {
  /** The cursor after the last line returned; pass it back to read only what came after. */
  readonly cursor: number
  readonly lines: readonly string[]
  /**
   * True when lines between the cursor asked for and the first line returned are gone: the buffer
   * dropped them, or `limit` left older ones out. The reader says so instead of showing a gap.
   */
  readonly truncated: boolean
}

/** The operational lines a process wrote, kept in memory for an operator to read back. */
export interface LogTail {
  /** Keep `line`, split on newlines; an empty line is dropped. */
  write(line: string): void
  /**
   * The lines after `cursor` (0, or absent, reads from the oldest kept line), at most `limit`, the
   * newest ones when more are waiting.
   */
  read(options?: { readonly cursor?: number; readonly limit?: number }): LogTailPage
}

export interface LogTailOptions {
  /** How many lines are kept; the oldest go first. Default 1000. */
  readonly capacity?: number
  /** A longer line is cut to this many characters and marked with `…`. Default 4000. */
  readonly maxLineChars?: number
}

const DEFAULT_CAPACITY = 1000
const DEFAULT_MAX_LINE_CHARS = 4000
/** The most lines one read returns, whatever `limit` asks for. */
export const LOG_TAIL_MAX_LIMIT = 5000

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 1)
    throw new HostError(
      'INVALID_OPTION',
      `createLogTail: ${name} must be a positive integer, got ${String(value)}`,
    )
  return value
}

/**
 * A bounded, in-memory tail of log lines, read by cursor as OpenClaw's `logs.tail` reads its file:
 * each read returns the cursor to continue from, and says when lines were skipped. It keeps what it
 * is given: mask secrets before `write`.
 */
export function createLogTail(options: LogTailOptions = {}): LogTail {
  const capacity = positiveInteger(options.capacity ?? DEFAULT_CAPACITY, 'capacity')
  const maxLineChars = positiveInteger(
    options.maxLineChars ?? DEFAULT_MAX_LINE_CHARS,
    'maxLineChars',
  )
  const kept: string[] = []
  // The number of lines ever written: the cursor of the newest kept line.
  let written = 0
  return {
    write(line) {
      for (const part of line.split('\n')) {
        if (part.trim() === '') continue
        kept.push(part.length > maxLineChars ? `${part.slice(0, maxLineChars)}…` : part)
        written += 1
        if (kept.length > capacity) kept.shift()
      }
    },
    read(given = {}) {
      const cursor = given.cursor ?? 0
      if (!Number.isInteger(cursor) || cursor < 0)
        throw new HostError(
          'INVALID_REQUEST',
          `cursor must be a non-negative integer, got ${String(cursor)}`,
        )
      const limit = positiveInteger(given.limit ?? LOG_TAIL_MAX_LIMIT, 'limit')
      // A cursor ahead of the tail (the process restarted, so the count began again) reads it all.
      const after = cursor > written ? 0 : cursor
      const oldest = written - kept.length
      const waiting = kept.slice(Math.max(after, oldest) - oldest)
      const lines = waiting.slice(-Math.min(limit, LOG_TAIL_MAX_LIMIT))
      // Lines numbered after `after` and before the first one returned were dropped or left out.
      return { cursor: written, lines, truncated: written - lines.length > after }
    },
  }
}
