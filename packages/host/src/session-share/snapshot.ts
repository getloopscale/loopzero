import { maskSecrets, redactSecrets } from 'loopzero-gateway'
import type { SessionMessage, SessionMessagePart } from 'loopzero-sdk'

import { SessionShareError } from './share-error.js'

/** The snapshot format this module writes and reads. */
export const SESSION_SNAPSHOT_VERSION = 1

/** One tool call a message made, as a reader of the transcript sees it. */
export interface SnapshotToolCall {
  readonly name: string
  /** The tool's output, masked and clipped; absent when tool outputs were dropped. */
  readonly output?: string
  readonly isError?: boolean
}

/** One message of a shared transcript. */
export interface SnapshotMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly toolCalls?: readonly SnapshotToolCall[]
}

/**
 * A session as it is shared: read-only, its text masked. It holds no tool input, no reasoning and
 * no file path the session did not write in its own text.
 */
export interface SessionSnapshot {
  readonly version: typeof SESSION_SNAPSHOT_VERSION
  readonly title: string
  /** What produced the session, such as an app name. */
  readonly source: string
  /** The person the session belongs to, in the source's own identifiers. */
  readonly owner?: string
  /** Everyone else who took part, in the source's own identifiers. */
  readonly participants: readonly string[]
  /** When the newest message was taken, ISO 8601. */
  readonly updatedAt: string
  readonly messages: readonly SnapshotMessage[]
  /** How many tool calls the shared messages made, kept even when their outputs were dropped. */
  readonly toolCallCount: number
  /** Whether messages were left out or text was clipped to fit the limits. */
  readonly truncated: boolean
}

/** The bounds a snapshot is held to, on the way out and on the way in. */
export interface SnapshotLimits {
  /** The newest messages kept. Default: 500. */
  readonly maxMessages?: number
  /** The longest text of one message, in UTF-16 units. Default: 8000. */
  readonly maxTextChars?: number
  /** The longest output of one tool call. Default: 2000. */
  readonly maxToolOutputChars?: number
}

export interface BuildSessionSnapshotOptions {
  readonly title: string
  readonly source: string
  readonly owner?: string
  readonly participants?: readonly string[]
  /**
   * The exact credential values this process holds (tokens, keys). Each is replaced before the
   * credential shapes the gateway knows (`redactSecrets`) are masked too.
   */
  readonly secrets?: readonly string[]
  /** `drop` (the default) keeps only each tool call's name; `keep` keeps its masked output too. */
  readonly toolOutput?: 'drop' | 'keep'
  readonly limits?: SnapshotLimits
  readonly now?: () => Date
}

const DEFAULT_LIMITS: Required<SnapshotLimits> = {
  maxMessages: 500,
  maxTextChars: 8000,
  maxToolOutputChars: 2000,
}
const MAX_TITLE_CHARS = 200
const MAX_NAME_CHARS = 200
const MAX_PARTICIPANTS = 100
const CLIP_MARK = '…'
const TOOL_CALL_LINE = /^\[tool call\] (.+)$/
const TOOL_RESULT_PREFIX = '[tool result]'

/** `text` with every given secret and every known credential shape masked. */
export function sanitizeShareText(text: string, secrets: readonly string[] = []): string {
  return redactSecrets(maskSecrets(text, secrets))
}

function clip(text: string, max: number): { text: string; clipped: boolean } {
  return text.length <= max
    ? { text, clipped: false }
    : { text: text.slice(0, max - CLIP_MARK.length) + CLIP_MARK, clipped: true }
}

function limitsOf(given: SnapshotLimits | undefined): Required<SnapshotLimits> {
  const limits = { ...DEFAULT_LIMITS, ...given }
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new SessionShareError(
        'invalid_options',
        `snapshot limit ${name} must be a positive integer, got ${String(value)}`,
      )
    }
  }
  return limits
}

function toolResultText(
  content: Extract<SessionMessagePart, { type: 'tool_result' }>['content'],
): string {
  if (typeof content === 'string') return content
  return content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n')
}

interface DraftMessage {
  role: 'user' | 'assistant'
  text: string
  toolCalls: { name: string; output?: string; isError?: boolean }[]
}

/**
 * The messages as drafts: text parts joined, tool calls named, each result attached to its call.
 * A message without structured parts is read from its flat text, where the SDK writes a call as
 * `[tool call] NAME` and a result as `[tool result] BODY`; such a result joins the latest call.
 */
function draftsOf(messages: readonly SessionMessage[]): DraftMessage[] {
  const drafts: DraftMessage[] = []
  const callsById = new Map<string, DraftMessage['toolCalls'][number]>()
  let lastCall: DraftMessage['toolCalls'][number] | undefined
  for (const message of messages) {
    const draft: DraftMessage = { role: message.role, text: '', toolCalls: [] }
    if (message.parts !== undefined) {
      const texts: string[] = []
      for (const part of message.parts) {
        if (part.type === 'text') texts.push(part.text)
        else if (part.type === 'tool_use') {
          const call = { name: part.name }
          draft.toolCalls.push(call)
          callsById.set(part.id, call)
          lastCall = call
        } else {
          const call = callsById.get(part.toolUseId)
          if (call !== undefined) {
            call.output = toolResultText(part.content)
            if (part.isError === true) call.isError = true
          }
        }
      }
      draft.text = texts.join('')
    } else if (message.text.startsWith(TOOL_RESULT_PREFIX)) {
      if (lastCall !== undefined)
        lastCall.output = message.text.slice(TOOL_RESULT_PREFIX.length).trim()
    } else {
      const lines: string[] = []
      for (const line of message.text.split('\n')) {
        const called = TOOL_CALL_LINE.exec(line.trim())
        if (called === null) lines.push(line)
        else {
          const call = { name: called[1].trim() }
          draft.toolCalls.push(call)
          lastCall = call
        }
      }
      draft.text = lines.join('\n')
    }
    draft.text = draft.text.trim()
    if (draft.text !== '' || draft.toolCalls.length > 0) drafts.push(draft)
  }
  return drafts
}

/**
 * A session's messages as a snapshot to share. User and assistant text is kept; reasoning and
 * tool inputs never are; tool outputs only with `toolOutput: 'keep'`. Every text (title included)
 * has the given secrets and every known credential shape masked, then is clipped to the limits;
 * the newest `maxMessages` messages are kept.
 *
 * Throws `SessionShareError` `empty_session` when no message has text or a tool call.
 */
export function buildSessionSnapshot(
  messages: readonly SessionMessage[],
  options: BuildSessionSnapshotOptions,
): SessionSnapshot {
  const limits = limitsOf(options.limits)
  const secrets = options.secrets ?? []
  // Read as `unknown`: a JavaScript caller can pass any value, and the type alone does not stop it.
  const toolOutput: unknown = options.toolOutput ?? 'drop'
  if (toolOutput !== 'drop' && toolOutput !== 'keep') {
    throw new SessionShareError(
      'invalid_options',
      `toolOutput must be "drop" or "keep", got ${JSON.stringify(toolOutput)}`,
    )
  }
  const keepOutput = toolOutput === 'keep'
  const drafts = draftsOf(messages)
  if (drafts.length === 0) {
    throw new SessionShareError('empty_session', 'the session has no message to share')
  }
  let truncated = drafts.length > limits.maxMessages
  const kept = drafts.slice(-limits.maxMessages)
  let toolCallCount = 0
  const shared = kept.map((draft): SnapshotMessage => {
    const text = clip(sanitizeShareText(draft.text, secrets), limits.maxTextChars)
    truncated ||= text.clipped
    toolCallCount += draft.toolCalls.length
    const toolCalls = draft.toolCalls.map((call): SnapshotToolCall => {
      const name = clip(sanitizeShareText(call.name, secrets), MAX_NAME_CHARS).text
      if (!keepOutput || call.output === undefined) return { name }
      const output = clip(sanitizeShareText(call.output, secrets), limits.maxToolOutputChars)
      truncated ||= output.clipped
      return { name, output: output.text, ...(call.isError === true ? { isError: true } : {}) }
    })
    return { role: draft.role, text: text.text, ...(toolCalls.length > 0 ? { toolCalls } : {}) }
  })
  const title = clip(sanitizeShareText(options.title.trim(), secrets), MAX_TITLE_CHARS).text
  if (title === '')
    throw new SessionShareError('invalid_options', 'a snapshot needs a non-blank title')
  if (options.source.trim() === '') {
    throw new SessionShareError('invalid_options', 'a snapshot needs a non-blank source')
  }
  return {
    version: SESSION_SNAPSHOT_VERSION,
    title,
    source: options.source.trim(),
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    participants: [...new Set(options.participants ?? [])].filter(
      (person) => person !== options.owner,
    ),
    updatedAt: (options.now?.() ?? new Date()).toISOString(),
    messages: shared,
    toolCallCount,
    truncated,
  }
}

const SNAPSHOT_FIELDS = new Set([
  'version',
  'title',
  'source',
  'owner',
  'participants',
  'updatedAt',
  'messages',
  'toolCallCount',
  'truncated',
])
const MESSAGE_FIELDS = new Set(['role', 'text', 'toolCalls'])
const TOOL_CALL_FIELDS = new Set(['name', 'output', 'isError'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(detail: string): never {
  throw new SessionShareError('invalid_snapshot', `snapshot ${detail}`)
}

function onlyFields(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  where: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key))
  if (unknown.length > 0) refuse(`${where} has unknown fields: ${unknown.join(', ')}`)
}

function boundedString(value: unknown, where: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') refuse(`${where} must be a string`)
  if (!allowEmpty && value.trim() === '') refuse(`${where} must not be blank`)
  if (value.length > max) refuse(`${where} is longer than ${String(max)} characters`)
  return value
}

/**
 * A snapshot received from elsewhere, checked field by field: unknown fields, a wrong version and
 * anything past `limits` are refused with `SessionShareError` `invalid_snapshot`. Its text is
 * masked again here, since a sender's own masking cannot be trusted.
 */
export function parseSessionSnapshot(raw: unknown, limits?: SnapshotLimits): SessionSnapshot {
  const bounds = limitsOf(limits)
  if (!isPlainObject(raw)) refuse('must be a JSON object')
  onlyFields(raw, SNAPSHOT_FIELDS, 'root')
  if (raw.version !== SESSION_SNAPSHOT_VERSION) {
    refuse(
      `version must be ${String(SESSION_SNAPSHOT_VERSION)}, got ${JSON.stringify(raw.version)}`,
    )
  }
  const title = boundedString(raw.title, 'title', MAX_TITLE_CHARS)
  const source = boundedString(raw.source, 'source', MAX_NAME_CHARS)
  const owner =
    raw.owner === undefined ? undefined : boundedString(raw.owner, 'owner', MAX_NAME_CHARS)
  if (!Array.isArray(raw.participants)) refuse('participants must be an array')
  if (raw.participants.length > MAX_PARTICIPANTS) {
    refuse(`participants holds more than ${String(MAX_PARTICIPANTS)} entries`)
  }
  const participants = raw.participants.map((person, index) =>
    boundedString(person, `participants[${String(index)}]`, MAX_NAME_CHARS),
  )
  const updatedAt = boundedString(raw.updatedAt, 'updatedAt', 64)
  if (Number.isNaN(Date.parse(updatedAt))) refuse('updatedAt must be an ISO 8601 date')
  if (!Number.isInteger(raw.toolCallCount) || (raw.toolCallCount as number) < 0) {
    refuse('toolCallCount must be a non-negative integer')
  }
  if (typeof raw.truncated !== 'boolean') refuse('truncated must be a boolean')
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    refuse('messages must be a non-empty array')
  }
  if (raw.messages.length > bounds.maxMessages) {
    refuse(`messages holds more than ${String(bounds.maxMessages)} entries`)
  }
  const messages = raw.messages.map((entry, index): SnapshotMessage => {
    const where = `messages[${String(index)}]`
    if (!isPlainObject(entry)) refuse(`${where} must be an object`)
    onlyFields(entry, MESSAGE_FIELDS, where)
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      refuse(`${where}.role must be "user" or "assistant"`)
    }
    const text = boundedString(entry.text, `${where}.text`, bounds.maxTextChars, true)
    if (entry.toolCalls === undefined) {
      if (text.trim() === '') refuse(`${where} has neither text nor tool calls`)
      return { role: entry.role, text: sanitizeShareText(text) }
    }
    if (!Array.isArray(entry.toolCalls)) refuse(`${where}.toolCalls must be an array`)
    const toolCalls = entry.toolCalls.map((call, callIndex): SnapshotToolCall => {
      const at = `${where}.toolCalls[${String(callIndex)}]`
      if (!isPlainObject(call)) refuse(`${at} must be an object`)
      onlyFields(call, TOOL_CALL_FIELDS, at)
      const name = sanitizeShareText(boundedString(call.name, `${at}.name`, MAX_NAME_CHARS))
      if (call.isError !== undefined && typeof call.isError !== 'boolean') {
        refuse(`${at}.isError must be a boolean`)
      }
      if (call.output === undefined) return { name }
      const output = boundedString(call.output, `${at}.output`, bounds.maxToolOutputChars, true)
      return {
        name,
        output: sanitizeShareText(output),
        ...(call.isError === true ? { isError: true } : {}),
      }
    })
    if (text.trim() === '' && toolCalls.length === 0)
      refuse(`${where} has neither text nor tool calls`)
    return {
      role: entry.role,
      text: sanitizeShareText(text),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    }
  })
  return {
    version: SESSION_SNAPSHOT_VERSION,
    title: sanitizeShareText(title),
    source,
    ...(owner === undefined ? {} : { owner }),
    participants,
    updatedAt: new Date(updatedAt).toISOString(),
    messages,
    toolCallCount: raw.toolCallCount as number,
    truncated: raw.truncated,
  }
}
