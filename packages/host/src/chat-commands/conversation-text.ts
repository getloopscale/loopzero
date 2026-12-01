import type { SessionMessage } from 'loopzero-sdk'

/** How `conversationText` names who said what. */
export interface ConversationLabels {
  readonly user: string
  readonly assistant: string
}

export interface ConversationTextOptions {
  /**
   * The longest text the result may be, in UTF-16 units (a chat platform's message limit). The
   * newest messages are kept; older ones are left out and counted. Default: no limit.
   */
  readonly maxChars?: number
  /** The first line of the text, such as the conversation's name. Default: none. */
  readonly title?: string
  readonly labels?: ConversationLabels
}

/** A conversation as one text, and how much of it the text holds. */
export interface ConversationText {
  readonly text: string
  /** The messages the text holds, newest last. */
  readonly included: number
  /** The older messages left out to fit `maxChars`. */
  readonly omitted: number
}

const DEFAULT_LABELS: ConversationLabels = { user: 'You', assistant: 'Assistant' }
/** The shortest limit that still fits a header, a label and some text. */
const MIN_CHARS = 80
const ELLIPSIS = '…'

const omittedLine = (count: number): string =>
  `(${String(count)} earlier ${count === 1 ? 'message' : 'messages'} left out to fit this chat)`

/**
 * A conversation as plain text, one `<label>: <text>` block per message, for a person to read or
 * save: the transcript `/export` hands over. Messages with no text (a tool round) are skipped. With
 * `maxChars`, the newest messages that fit are kept and a first line says how many were left out;
 * a newest message that alone is too long is cut at its start, so its end, the latest words, stays.
 */
export function conversationText(
  messages: readonly SessionMessage[],
  options: ConversationTextOptions = {},
): ConversationText {
  const { maxChars, title } = options
  if (maxChars !== undefined && (!Number.isInteger(maxChars) || maxChars < MIN_CHARS)) {
    throw new RangeError(
      `conversationText: maxChars must be an integer of at least ${String(MIN_CHARS)}, got ${String(maxChars)}`,
    )
  }
  const labels = options.labels ?? DEFAULT_LABELS
  const blocks = messages
    .filter((message) => message.text.trim() !== '')
    .map(
      (message) =>
        `${message.role === 'user' ? labels.user : labels.assistant}: ${message.text.trim()}`,
    )
  const head = title === undefined || title.trim() === '' ? [] : [title.trim()]
  const join = (parts: readonly string[]): string => parts.join('\n\n')
  if (maxChars === undefined || join([...head, ...blocks]).length <= maxChars) {
    return { text: join([...head, ...blocks]), included: blocks.length, omitted: 0 }
  }
  // Newest first: keep each block while the whole, with the line naming what was left out, fits.
  const kept: string[] = []
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const omitted = index
    const candidate = join([
      ...head,
      ...(omitted > 0 ? [omittedLine(omitted)] : []),
      blocks[index],
      ...kept,
    ])
    if (candidate.length > maxChars) break
    kept.unshift(blocks[index])
  }
  if (kept.length === 0) {
    const newest = blocks.at(-1)!
    const omitted = blocks.length - 1
    const prefix = join([...head, ...(omitted > 0 ? [omittedLine(omitted)] : [])])
    const room = maxChars - (prefix === '' ? 0 : prefix.length + 2) - ELLIPSIS.length
    let start = newest.length - Math.max(room, 0)
    // Never start on the second half of a surrogate pair: that would leave half a character.
    if (/[\uDC00-\uDFFF]/.test(newest.charAt(start))) start += 1
    const cut = `${ELLIPSIS}${newest.slice(start)}`
    return { text: prefix === '' ? cut : join([prefix, cut]), included: 1, omitted }
  }
  const omitted = blocks.length - kept.length
  return {
    text: join([...head, ...(omitted > 0 ? [omittedLine(omitted)] : []), ...kept]),
    included: kept.length,
    omitted,
  }
}
