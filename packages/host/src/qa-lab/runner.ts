import { randomBytes } from 'node:crypto'

import type {
  SyntheticChannel,
  SyntheticChatType,
  SyntheticEntry,
  SyntheticEntryKind,
  SyntheticInbound,
} from '../synthetic-channel/channel.js'

import {
  type Expectation,
  type JudgeStep,
  QaLabError,
  type Scenario,
  type ScenarioFile,
  type ScenarioStep,
} from './scenario-file.js'

/** What a runner needs from a synthetic channel, in this process or behind HTTP. */
export interface ScenarioDriver {
  /** Inject a message; resolves once it is recorded, with its transcript `seq`. */
  inject(message: SyntheticInbound): Promise<{ readonly seq: number; readonly messageId: string }>
  /** The entries after `after` in `chatId` of the given kinds; waits up to `timeoutMs` for a first one. */
  next(query: {
    readonly after: number
    readonly chatId: string
    readonly kinds: readonly SyntheticEntryKind[]
    readonly timeoutMs: number
  }): Promise<readonly SyntheticEntry[]>
  /** Every entry of `chatId`, for the report. */
  transcript(chatId: string): Promise<readonly SyntheticEntry[]>
}

/** A driver over a channel in this process. */
export function localScenarioDriver(channel: SyntheticChannel): ScenarioDriver {
  return {
    inject: (message) => {
      const injected = channel.inject(message)
      return Promise.resolve({ seq: injected.seq, messageId: injected.messageId })
    },
    next: (query) => channel.next(query),
    transcript: (chatId) => Promise.resolve(channel.transcript({ chatId })),
  }
}

export interface HttpScenarioDriverOptions {
  /** Where `syntheticChannelRoutes` is served, base path included: `http://127.0.0.1:8080/synthetic`. */
  readonly baseUrl: string
  /** Sent as `Authorization: Bearer <token>`; never written anywhere else. */
  readonly token: string
  readonly fetch?: typeof fetch
  /** The longest single wait the server allows; longer waits are split. Default: 25000. */
  readonly maxWaitMs?: number
}

function withoutTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url[end - 1] === '/') end -= 1
  return url.slice(0, end)
}

/** `: <why>` from a refusal's JSON body, or nothing. */
function reasonOf(body: Record<string, unknown> | undefined): string {
  if (typeof body?.message === 'string') return `: ${body.message}`
  if (typeof body?.error === 'string') return `: ${body.error}`
  return ''
}

/** A driver over `syntheticChannelRoutes` in another process. */
export function httpScenarioDriver(options: HttpScenarioDriverOptions): ScenarioDriver {
  const call = options.fetch ?? fetch
  const base = withoutTrailingSlashes(options.baseUrl)
  const maxWaitMs = options.maxWaitMs ?? 25_000
  const request = async (path: string, init: RequestInit = {}): Promise<unknown> => {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${options.token}`)
    let response: Response
    try {
      response = await call(`${base}${path}`, { ...init, headers })
    } catch (error) {
      throw new QaLabError(
        'driver_failed',
        `cannot reach the synthetic channel at ${base}: ${(error as Error).message}`,
        { cause: error },
      )
    }
    const body = (await response.json().catch(() => undefined)) as
      | Record<string, unknown>
      | undefined
    if (!response.ok)
      throw new QaLabError(
        'driver_failed',
        `the synthetic channel at ${base} answered HTTP ${response.status}${reasonOf(body)}`,
      )
    return body
  }
  const entriesOf = (body: unknown): readonly SyntheticEntry[] =>
    ((body as { entries?: unknown }).entries ?? []) as readonly SyntheticEntry[]
  return {
    inject: async (message) => {
      const body = (await request('/inbound', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(message),
      })) as { seq: number; messageId: string }
      return { seq: body.seq, messageId: body.messageId }
    },
    next: async (query) => {
      const deadline = Date.now() + query.timeoutMs
      for (;;) {
        const wait = Math.max(0, Math.min(maxWaitMs, deadline - Date.now()))
        const params = new URLSearchParams({
          after: String(query.after),
          chatId: query.chatId,
          kinds: query.kinds.join(','),
          timeoutMs: String(wait),
        })
        const entries = entriesOf(await request(`/next?${params}`))
        if (entries.length > 0 || Date.now() >= deadline) return entries
      }
    },
    transcript: async (chatId) =>
      entriesOf(await request(`/transcript?${new URLSearchParams({ after: '0', chatId })}`)),
  }
}

/** One message of a chat, as a {@link ScenarioJudge} reads it. An edited message has its last text. */
export interface ChatMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
  /** Who wrote a `user` message. */
  readonly senderId?: string
}

/**
 * Scores a conversation from 0 to 1 against a criterion. `Scorers.judgedConversation` from
 * `loopzero-sdk/eval` is one: pass it the criterion, and the conversation in its score context.
 */
export type ScenarioJudge = (request: {
  readonly criteria: string
  readonly conversation: readonly ChatMessage[]
}) => Promise<{ readonly score: number; readonly reason?: string }>

/** The outcome of one step. */
export interface StepReport {
  readonly index: number
  readonly type: 'send' | 'expect' | 'expectSilence' | 'judge'
  readonly ok: boolean
  readonly durationMs: number
  /** The chat id the step used, run prefix included. */
  readonly chatId: string
  /** For `expect`: the entry that matched. For `send`: the inbound entry's `seq`. */
  readonly matched?: SyntheticEntry
  readonly seq?: number
  /** For `judge`: what the judge gave the conversation. */
  readonly score?: number
  /** Why the step failed, in one sentence. */
  readonly error?: string
}

export interface ScenarioReport {
  readonly id: string
  readonly title?: string
  readonly ok: boolean
  readonly durationMs: number
  readonly steps: readonly StepReport[]
  /** Every entry of the scenario's chats, in order. */
  readonly transcript: readonly SyntheticEntry[]
}

/** The machine-readable result of a run. */
export interface QaRunReport {
  readonly ok: boolean
  readonly runId: string
  readonly startedAt: string
  readonly durationMs: number
  readonly passed: number
  readonly failed: number
  readonly scenarios: readonly ScenarioReport[]
}

export interface RunScenariosOptions {
  /** Only these scenario ids, in file order. Unknown ids throw `scenario_not_found`. */
  readonly only?: readonly string[]
  /** Prefixes every chat id so runs never share a conversation. Default: a random 8-hex id. */
  readonly runId?: string
  /** Stop after the first failed scenario. Default: false. */
  readonly failFast?: boolean
  /** Answers the `judge` steps. A file that has one and no judge here throws `judge_missing`. */
  readonly judge?: ScenarioJudge
  /** Told when each scenario finishes. */
  readonly onScenario?: (report: ScenarioReport) => void
  readonly now?: () => number
}

const MESSAGE_KINDS: Readonly<
  Record<NonNullable<Expectation['kind']>, readonly SyntheticEntryKind[]>
> = {
  message: ['sent', 'edited'],
  sent: ['sent'],
  edited: ['edited'],
  reaction: ['reaction'],
  typing: ['typing'],
}
const DEFAULT_STEP_TIMEOUT_MS = 60_000
const DEFAULT_JUDGE_MIN = 0.5

function list(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return []
  return typeof value === 'string' ? [value] : value
}

/** Whether `entry` satisfies every field of `expectation`. */
export function entryMatches(entry: SyntheticEntry, expectation: Expectation): boolean {
  if (!MESSAGE_KINDS[expectation.kind ?? 'message'].includes(entry.kind)) return false
  if (expectation.emoji !== undefined && entry.emoji !== expectation.emoji) return false
  const fold = (value: string): string =>
    expectation.ignoreCase === true ? value.toLowerCase() : value
  const textOf = fold(entry.text ?? '')
  if (!list(expectation.contains).every((part) => textOf.includes(fold(part)))) return false
  if (list(expectation.notContains).some((part) => textOf.includes(fold(part)))) return false
  if (expectation.equals !== undefined && textOf.trim() !== fold(expectation.equals).trim())
    return false
  if (
    expectation.matches !== undefined &&
    // eslint-disable-next-line security/detect-non-literal-regexp -- the pattern comes from the operator's own scenario file
    !new RegExp(expectation.matches, expectation.flags ?? '').test(entry.text ?? '')
  )
    return false
  return true
}

function describeExpectation(expectation: Expectation): string {
  const parts = [`a ${expectation.kind ?? 'message'}`]
  const contains = list(expectation.contains)
  if (contains.length > 0)
    parts.push(`containing ${contains.map((part) => JSON.stringify(part)).join(' and ')}`)
  if (expectation.equals !== undefined) parts.push(`equal to ${JSON.stringify(expectation.equals)}`)
  if (expectation.matches !== undefined)
    parts.push(`matching /${expectation.matches}/${expectation.flags ?? ''}`)
  if (expectation.emoji !== undefined) parts.push(`with ${expectation.emoji}`)
  return parts.join(' ')
}

/** What was said in a chat, in order: an edit replaces the text of the message it edits. */
function conversationOf(entries: readonly SyntheticEntry[]): ChatMessage[] {
  const messages = new Map<string, ChatMessage>()
  for (const entry of entries) {
    const text = entry.text ?? ''
    if (entry.kind === 'inbound')
      messages.set(`in:${entry.messageId}`, { role: 'user', text, senderId: entry.senderId })
    else if (entry.kind === 'sent' || entry.kind === 'edited')
      messages.set(`out:${entry.messageId}`, { role: 'assistant', text })
  }
  return [...messages.values()]
}

/** Have `judge` score the chat, and hold the score to the step's limit. */
async function judgeChat(
  judge: ScenarioJudge | undefined,
  step: JudgeStep['judge'],
  entries: readonly SyntheticEntry[],
): Promise<Pick<StepReport, 'ok' | 'score' | 'error'>> {
  if (judge === undefined) return { ok: false, error: 'the run has no judge' }
  const min = step.min ?? DEFAULT_JUDGE_MIN
  try {
    const { score, reason } = await judge({
      criteria: step.criteria,
      conversation: conversationOf(entries),
    })
    if (!(score >= 0 && score <= 1))
      return { ok: false, error: `the judge gave ${score}, which is not a score from 0 to 1` }
    if (score >= min) return { ok: true, score }
    const because = reason === undefined ? '' : `: ${reason}`
    return { ok: false, score, error: `the judge scored ${score}, below ${min}${because}` }
  } catch (error) {
    return { ok: false, error: `the judge failed: ${(error as Error).message}` }
  }
}

/** Refuse scenarios that have a `judge` step when nothing can answer it. */
export function requireJudge(
  scenarios: readonly Scenario[],
  judge: ScenarioJudge | undefined,
): void {
  if (judge !== undefined) return
  const judged = scenarios.find((scenario) => scenario.steps.some((step) => 'judge' in step))
  if (judged !== undefined)
    throw new QaLabError(
      'judge_missing',
      `scenario "${judged.id}" has a judge step and the run has no judge`,
    )
}

// eslint-disable-next-line max-lines-per-function -- the life of one scenario, from its chats to its report
async function runScenario(
  scenario: Scenario,
  driver: ScenarioDriver,
  runId: string,
  now: () => number,
  judge: ScenarioJudge | undefined,
): Promise<ScenarioReport> {
  const began = now()
  const chatType = (key: string): SyntheticChatType => scenario.chats?.[key]?.type ?? 'dm'
  const chatIdOf = (key: string): string => `qa-${runId}-${scenario.id}-${key}`
  const stepTimeout = scenario.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS
  const cursors = new Map<string, number>()
  const usedChats = new Set<string>()
  const steps: StepReport[] = []
  let ok = true
  for (const [index, step] of scenario.steps.entries()) {
    const started = now()
    const report = await runStep(step, index)
    steps.push({ ...report, durationMs: now() - started })
    if (!report.ok) {
      ok = false
      break
    }
  }
  const transcript = (await Promise.all([...usedChats].map((chatId) => driver.transcript(chatId))))
    .flat()
    .sort((a, b) => a.seq - b.seq)
  return {
    id: scenario.id,
    ...(scenario.title === undefined ? {} : { title: scenario.title }),
    ok,
    durationMs: now() - began,
    steps,
    transcript,
  }

  // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one branch per kind of step
  async function runStep(
    step: ScenarioStep,
    index: number,
  ): Promise<Omit<StepReport, 'durationMs'>> {
    if ('send' in step) {
      const key = step.chat ?? 'main'
      const chatId = chatIdOf(key)
      usedChats.add(chatId)
      try {
        const { seq } = await driver.inject({
          chatId,
          chatType: chatType(key),
          senderId: step.as ?? scenario.sender ?? 'qa-user',
          text: step.send,
        })
        // Every expectation in this chat looks only at what came after the latest message sent to it.
        cursors.set(chatId, seq)
        return { index, type: 'send', ok: true, chatId, seq }
      } catch (error) {
        return { index, type: 'send', ok: false, chatId, error: (error as Error).message }
      }
    }
    if ('expectSilence' in step) {
      const chatId = chatIdOf(step.expectSilence.chat ?? 'main')
      usedChats.add(chatId)
      const after = cursors.get(chatId) ?? 0
      const deadline = now() + step.expectSilence.forMs
      for (;;) {
        const remaining = deadline - now()
        if (remaining <= 0) return { index, type: 'expectSilence', ok: true, chatId }
        const spoken = (
          await driver.next({ after, chatId, kinds: ['sent', 'edited'], timeoutMs: remaining })
        ).at(0)
        if (spoken !== undefined)
          return {
            index,
            type: 'expectSilence',
            ok: false,
            chatId,
            matched: spoken,
            error: `the bot ${spoken.kind} a message within ${step.expectSilence.forMs} ms: ${JSON.stringify(spoken.text ?? '')}`,
          }
      }
    }
    if ('judge' in step) {
      const chatId = chatIdOf(step.judge.chat ?? 'main')
      const judged = await judgeChat(judge, step.judge, await driver.transcript(chatId))
      return { index, type: 'judge', chatId, ...judged }
    }
    const expectation = step.expect
    const chatId = chatIdOf(expectation.chat ?? 'main')
    usedChats.add(chatId)
    const timeoutMs = expectation.timeoutMs ?? stepTimeout
    const deadline = now() + timeoutMs
    const kinds = [...MESSAGE_KINDS[expectation.kind ?? 'message'], 'undelivered' as const]
    let after = cursors.get(chatId) ?? 0
    const seen: SyntheticEntry[] = []
    for (;;) {
      const remaining = deadline - now()
      if (remaining <= 0) break
      const entries = await driver.next({ after, chatId, kinds, timeoutMs: remaining })
      for (const entry of entries) {
        after = entry.seq
        if (entry.kind === 'undelivered')
          return {
            index,
            type: 'expect',
            ok: false,
            chatId,
            matched: entry,
            error: `the message ${entry.messageId} was not delivered (${entry.reason ?? 'unknown'})`,
          }
        if (entryMatches(entry, expectation)) {
          // The next expectation in this chat starts after the entry this one consumed.
          cursors.set(chatId, entry.seq)
          return { index, type: 'expect', ok: true, chatId, matched: entry }
        }
        seen.push(entry)
      }
    }
    const last = seen.at(-1)
    const lastSeen =
      last === undefined
        ? 'the bot did nothing in this chat'
        : 'the last was ' + last.kind + ' ' + JSON.stringify(last.text ?? last.emoji ?? '')
    return {
      index,
      type: 'expect',
      ok: false,
      chatId,
      error: `waited ${timeoutMs} ms for ${describeExpectation(expectation)}; ${lastSeen}`,
    }
  }
}

/**
 * Run the scenarios of `file` one after another through `driver` and report each step.
 *
 * Each scenario's chats get ids of their own (`qa-<runId>-<scenario>-<chat>`), so a bot that keeps
 * a conversation per chat starts every scenario fresh. A scenario stops at its first failed step;
 * the run goes on with the next scenario unless `failFast`.
 */
export async function runScenarios(
  file: ScenarioFile,
  driver: ScenarioDriver,
  options: RunScenariosOptions = {},
): Promise<QaRunReport> {
  const now = options.now ?? Date.now
  const runId = options.runId ?? randomBytes(4).toString('hex')
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(runId))
    throw new QaLabError('invalid_option', 'runId must be 1 to 32 letters, digits, "_" or "-"')
  const known = new Set(file.scenarios.map((scenario) => scenario.id))
  const missing = (options.only ?? []).filter((id) => !known.has(id))
  if (missing.length > 0)
    throw new QaLabError(
      'scenario_not_found',
      `no scenario with id ${missing.map((id) => JSON.stringify(id)).join(', ')}`,
    )
  const { only } = options
  const selected =
    only === undefined
      ? file.scenarios
      : file.scenarios.filter((scenario) => only.includes(scenario.id))
  requireJudge(selected, options.judge)
  const began = now()
  const reports: ScenarioReport[] = []
  for (const scenario of selected) {
    const report = await runScenario(scenario, driver, runId, now, options.judge)
    reports.push(report)
    options.onScenario?.(report)
    if (!report.ok && options.failFast === true) break
  }
  const passed = reports.filter((report) => report.ok).length
  return {
    ok: passed === reports.length && reports.length === selected.length,
    runId,
    startedAt: new Date(began).toISOString(),
    durationMs: now() - began,
    passed,
    failed: reports.length - passed,
    scenarios: reports,
  }
}
