import { HostError } from '../host-error.js'
import type { SyntheticChatType } from '../synthetic-channel/channel.js'

/** Why a scenario file or a run was refused. Stable and machine-readable. */
export type QaLabErrorCode =
  | 'scenario_file_invalid'
  | 'scenario_not_found'
  | 'driver_failed'
  | 'run_in_progress'
  | 'invalid_option'
  | 'judge_missing'

/** A QA Lab refusal. A file error's message names the field: `scenarios[0].steps[2].expect.timeoutMs ...`. */
export class QaLabError extends HostError {
  declare readonly code: QaLabErrorCode

  constructor(code: QaLabErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'QaLabError'
  }
}

/** Send one message as a sender in a chat. */
export interface SendStep {
  readonly send: string
  /** The sender id. Default: the scenario's `sender`. */
  readonly as?: string
  /** The chat key. Default: `main`. */
  readonly chat?: string
}

/** What a bot entry must be for an `expect` step to pass. Every field given must hold. */
export interface Expectation {
  /** `message` (default) is a sent message or an edit of one. */
  readonly kind?: 'message' | 'sent' | 'edited' | 'reaction' | 'typing'
  /** Text the message must contain; every string of a list. */
  readonly contains?: string | readonly string[]
  /** Text the message must not contain. */
  readonly notContains?: string | readonly string[]
  /** The whole text, trimmed. */
  readonly equals?: string
  /** A regular expression the text must match. */
  readonly matches?: string
  /** Flags for `matches`, such as `i`. */
  readonly flags?: string
  /** Compare `contains`, `notContains` and `equals` without case. Default: false. */
  readonly ignoreCase?: boolean
  /** For a reaction: the emoji. */
  readonly emoji?: string
  /** The chat key. Default: `main`. */
  readonly chat?: string
  /** How long to wait. Default: the scenario's `stepTimeoutMs`. */
  readonly timeoutMs?: number
}

/** Wait for the bot to do something that matches. Entries that do not match are passed over. */
export interface ExpectStep {
  readonly expect: Expectation
}

/** Pass only if the bot sends or edits nothing in the chat for `forMs`. */
export interface ExpectSilenceStep {
  readonly expectSilence: { readonly forMs: number; readonly chat?: string }
}

/** Have the run's judge score the chat so far against `criteria`, and pass from `min` up. */
export interface JudgeStep {
  readonly judge: {
    /** What the bot must have done across the conversation, in one sentence. */
    readonly criteria: string
    /** The lowest score that passes, from 0 to 1. Default: 0.5. */
    readonly min?: number
    /** The chat key. Default: `main`. */
    readonly chat?: string
  }
}

export type ScenarioStep = SendStep | ExpectStep | ExpectSilenceStep | JudgeStep

export interface Scenario {
  readonly id: string
  readonly title?: string
  /** The default sender of `send` steps. Default: `qa-user`. */
  readonly sender?: string
  /** The chats by key; `main` is a DM unless declared. */
  readonly chats?: Readonly<Record<string, { readonly type: SyntheticChatType }>>
  /** The default wait of an `expect` step. Default: 60000. */
  readonly stepTimeoutMs?: number
  readonly steps: readonly ScenarioStep[]
}

/** A scenario file: `{ "version": 1, "scenarios": [...] }`. */
export interface ScenarioFile {
  readonly version: 1
  readonly scenarios: readonly Scenario[]
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const MAX_TIMEOUT_MS = 600_000
const KINDS = ['message', 'sent', 'edited', 'reaction', 'typing'] as const
const NOT_AN_OBJECT = 'must be an object'
const CHAT_TYPES: ReadonlySet<SyntheticChatType> = new Set(['dm', 'group', 'thread'])

type Json = Readonly<Record<string, unknown>>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(path: string, message: string): never {
  throw new QaLabError('scenario_file_invalid', `${path} ${message}`)
}

function only(value: Json, path: string, allowed: readonly string[]): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      fail(`${path}.${key}`, `is not a known field (expected one of ${allowed.join(', ')})`)
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') fail(path, 'must be a non-empty string')
  return value
}

function texts(value: unknown, path: string): void {
  if (typeof value === 'string') {
    text(value, path)
    return
  }
  if (!Array.isArray(value) || value.length === 0)
    fail(path, 'must be a string or a non-empty list of strings')
  value.forEach((item, index) => text(item, `${path}[${index}]`))
}

function duration(value: unknown, path: string): void {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_TIMEOUT_MS)
    fail(path, `must be an integer from 1 to ${MAX_TIMEOUT_MS}`)
}

function chatKey(value: unknown, path: string, chats: ReadonlySet<string>): void {
  if (typeof value !== 'string' || !chats.has(value))
    fail(path, `must name a declared chat (${[...chats].join(', ')})`)
}

function checkJudgeStep(step: Json, path: string, chats: ReadonlySet<string>): void {
  only(step, path, ['judge'])
  const at = `${path}.judge`
  const judge = step.judge
  if (!isObject(judge)) fail(at, NOT_AN_OBJECT)
  only(judge, at, ['criteria', 'min', 'chat'])
  text(judge.criteria, `${at}.criteria`)
  if (
    judge.min !== undefined &&
    !(typeof judge.min === 'number' && judge.min >= 0 && judge.min <= 1)
  )
    fail(`${at}.min`, 'must be a number from 0 to 1')
  if (judge.chat !== undefined) chatKey(judge.chat, `${at}.chat`, chats)
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one branch per kind of step
function checkStep(step: unknown, path: string, chats: ReadonlySet<string>): void {
  if (!isObject(step)) fail(path, NOT_AN_OBJECT)
  const kinds = ['send', 'expect', 'expectSilence', 'judge'].filter((key) => key in step)
  if (kinds.length !== 1)
    fail(path, 'must hold exactly one of send, expect, expectSilence or judge')
  if ('judge' in step) {
    checkJudgeStep(step, path, chats)
    return
  }
  if ('send' in step) {
    only(step, path, ['send', 'as', 'chat'])
    text(step.send, `${path}.send`)
    if (step.as !== undefined && (typeof step.as !== 'string' || !ID.test(step.as)))
      fail(`${path}.as`, 'must be a sender id of letters, digits, "_" or "-"')
    if (step.chat !== undefined) chatKey(step.chat, `${path}.chat`, chats)
    return
  }
  if ('expectSilence' in step) {
    only(step, path, ['expectSilence'])
    const silence = step.expectSilence
    if (!isObject(silence)) fail(`${path}.expectSilence`, NOT_AN_OBJECT)
    only(silence, `${path}.expectSilence`, ['forMs', 'chat'])
    duration(silence.forMs, `${path}.expectSilence.forMs`)
    if (silence.chat !== undefined) chatKey(silence.chat, `${path}.expectSilence.chat`, chats)
    return
  }
  only(step, path, ['expect'])
  const expect = step.expect
  const at = `${path}.expect`
  if (!isObject(expect)) fail(at, NOT_AN_OBJECT)
  only(expect, at, [
    'kind',
    'contains',
    'notContains',
    'equals',
    'matches',
    'flags',
    'ignoreCase',
    'emoji',
    'chat',
    'timeoutMs',
  ])
  if (expect.kind !== undefined && !(KINDS as readonly unknown[]).includes(expect.kind))
    fail(`${at}.kind`, `must be one of ${KINDS.join(', ')}`)
  if (expect.contains !== undefined) texts(expect.contains, `${at}.contains`)
  if (expect.notContains !== undefined) texts(expect.notContains, `${at}.notContains`)
  if (expect.equals !== undefined && typeof expect.equals !== 'string')
    fail(`${at}.equals`, 'must be a string')
  if (expect.emoji !== undefined) text(expect.emoji, `${at}.emoji`)
  if (
    expect.flags !== undefined &&
    (typeof expect.flags !== 'string' || !/^[imsu]*$/.test(expect.flags))
  )
    fail(`${at}.flags`, 'must hold only the flags i, m, s or u')
  if (expect.matches !== undefined) {
    text(expect.matches, `${at}.matches`)
    try {
      // eslint-disable-next-line security/detect-non-literal-regexp -- compiled here to refuse a scenario file with an invalid pattern
      new RegExp(expect.matches as string, expect.flags ?? '')
    } catch (error) {
      fail(`${at}.matches`, `is not a valid regular expression: ${(error as Error).message}`)
    }
  }
  if (expect.ignoreCase !== undefined && typeof expect.ignoreCase !== 'boolean')
    fail(`${at}.ignoreCase`, 'must be true or false')
  if (expect.chat !== undefined) chatKey(expect.chat, `${at}.chat`, chats)
  if (expect.timeoutMs !== undefined) duration(expect.timeoutMs, `${at}.timeoutMs`)
  const kind = (expect.kind as string | undefined) ?? 'message'
  const onText = ['contains', 'notContains', 'equals', 'matches'].some(
    (key) => expect[key] !== undefined,
  )
  if ((kind === 'reaction' || kind === 'typing') && onText)
    fail(at, `checks text, which a ${kind} has none of`)
  if (expect.emoji !== undefined && kind !== 'reaction')
    fail(`${at}.emoji`, 'applies to kind "reaction" only')
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one check per field of a scenario
function checkScenario(value: unknown, path: string, seen: Set<string>): void {
  if (!isObject(value)) fail(path, NOT_AN_OBJECT)
  only(value, path, ['id', 'title', 'sender', 'chats', 'stepTimeoutMs', 'steps'])
  if (typeof value.id !== 'string' || !ID.test(value.id))
    fail(`${path}.id`, 'must be 1 to 64 letters, digits, "_" or "-"')
  if (seen.has(value.id)) fail(`${path}.id`, `repeats the id "${value.id}"`)
  seen.add(value.id)
  if (value.title !== undefined) text(value.title, `${path}.title`)
  if (value.sender !== undefined && (typeof value.sender !== 'string' || !ID.test(value.sender)))
    fail(`${path}.sender`, 'must be a sender id of letters, digits, "_" or "-"')
  if (value.stepTimeoutMs !== undefined) duration(value.stepTimeoutMs, `${path}.stepTimeoutMs`)
  const chats = new Set(['main'])
  if (value.chats !== undefined) {
    if (!isObject(value.chats)) fail(`${path}.chats`, 'must be an object of chat keys')
    for (const [key, chat] of Object.entries(value.chats)) {
      const at = `${path}.chats.${key}`
      if (!KEY.test(key)) fail(at, 'is not a chat key of letters, digits, "_" or "-"')
      if (!isObject(chat)) fail(at, NOT_AN_OBJECT)
      only(chat, at, ['type'])
      if (!CHAT_TYPES.has(chat.type as SyntheticChatType))
        fail(`${at}.type`, 'must be dm, group or thread')
      chats.add(key)
    }
  }
  if (!Array.isArray(value.steps) || value.steps.length === 0)
    fail(`${path}.steps`, 'must be a non-empty list')
  if (!value.steps.some((step) => isObject(step) && 'send' in step))
    fail(`${path}.steps`, 'must hold at least one send step')
  value.steps.forEach((step, index) => {
    checkStep(step, `${path}.steps[${index}]`, chats)
  })
}

/** Check a parsed value against the scenario file format; throws `scenario_file_invalid` naming the field. */
export function checkScenarioFile(value: unknown): ScenarioFile {
  if (!isObject(value)) fail('the file', 'must be a JSON object')
  only(value, 'the file', ['version', 'scenarios', '$schema'])
  if (value.version !== 1) fail('version', 'must be 1')
  if (!Array.isArray(value.scenarios) || value.scenarios.length === 0)
    fail('scenarios', 'must be a non-empty list')
  const seen = new Set<string>()
  value.scenarios.forEach((scenario, index) => {
    checkScenario(scenario, `scenarios[${index}]`, seen)
  })
  return value as unknown as ScenarioFile
}

/** Parse the text of a scenario file; `source` names the file in the error. */
export function parseScenarioFile(source: string, textOfFile: string): ScenarioFile {
  let value: unknown
  try {
    value = JSON.parse(textOfFile)
  } catch (error) {
    throw new QaLabError(
      'scenario_file_invalid',
      `${source}: not valid JSON: ${(error as Error).message}`,
    )
  }
  try {
    return checkScenarioFile(value)
  } catch (error) {
    if (error instanceof QaLabError) throw new QaLabError(error.code, `${source}: ${error.message}`)
    throw error
  }
}
