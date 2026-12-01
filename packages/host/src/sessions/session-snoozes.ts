import { isNonBlankString, isRecord, openJsonRecords } from './json-records.js'
import { readSessionChat, type SessionChat } from './session-chat.js'
import { SessionError } from './session-error.js'

/** One session put aside until `until`, and the chat its reminder goes to. */
export interface SessionSnooze {
  readonly sessionKey: string
  readonly chat: SessionChat
  /** When the session comes back, in epoch milliseconds. */
  readonly until: number
  /** When the snooze was asked for; a user message accepted after this cancels it. */
  readonly requestedAt: number
  /** What the reminder says the session was put aside for. */
  readonly note?: string
}

/** What a delivery attempt reports; `loopzero-agents`' `DeliverPort` and `gatewayDeliverPort` return this shape. */
export interface SnoozeDeliveryResult {
  readonly ok: boolean
  readonly error?: { readonly code: string }
}

/** The timer the snoozes run on; `setTimeout` and `clearTimeout` by default. */
export interface SnoozeTimers {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

export interface SessionSnoozesOptions {
  /** Where the snoozes are kept, so a snooze outlives a restart. */
  readonly file: string
  /** Sends the reminder to the session's chat. No agent run is started for it. */
  readonly deliver: (chat: SessionChat, text: string) => Promise<SnoozeDeliveryResult>
  /** Where a reminder that could not be sent is reported. Default: stderr. */
  readonly write?: (line: string) => void
  readonly clock?: () => number
  readonly timers?: SnoozeTimers
  /** How long a reminder that could not be sent waits before the next attempt. Default: 60 000. */
  readonly retryDelayMs?: number
  /** How many attempts a reminder gets before it is dropped (and reported). Default: 30. */
  readonly maxAttempts?: number
  /** The longest snooze accepted. Default: 366 days. */
  readonly maxSnoozeMs?: number
  /** The reminder's text. Default: {@link snoozeReminderText}. */
  readonly reminderText?: (snooze: SessionSnooze) => string
}

export interface SessionSnoozes {
  /**
   * Put `sessionKey` aside until `until` and keep it in the file. A session already snoozed gets the
   * new time. A time not in the future, or past the longest snooze, is `invalid_input`.
   */
  snooze(request: {
    readonly sessionKey: string
    readonly chat: SessionChat
    readonly until: number
    readonly note?: string
  }): Promise<SessionSnooze>
  /** Bring the session back now, with no reminder; `false` when it was not snoozed. */
  wake(sessionKey: string): Promise<boolean>
  /**
   * A user message reached the session at `at`: a snooze asked for before it is cancelled (the person
   * is back). Resolves `true` when one was.
   */
  userMessage(sessionKey: string, at: number): Promise<boolean>
  get(sessionKey: string): SessionSnooze | undefined
  /** Every pending snooze, soonest first. */
  list(): SessionSnooze[]
  /** Arm a timer for every stored snooze; one already due fires at once. Does nothing after `stop()`. */
  start(): void
  /** Clear every timer. The snoozes stay in the file for the next start. */
  stop(): void
}

/** The longest delay `setTimeout` keeps; a later time is reached in steps. */
const MAX_TIMER_MS = 2_147_483_647
const DAY_MS = 86_400_000
const DEFAULT_MAX_SNOOZE_MS = 366 * DAY_MS
const NOTE_LIMIT = 500

/** `Back from snooze: <note>`, or a line saying when it was set aside when there is no note. */
export function snoozeReminderText(snooze: SessionSnooze): string {
  const note = snooze.note?.trim()
  return note === undefined || note === ''
    ? `This conversation is back from snooze (set aside at ${new Date(snooze.requestedAt).toISOString()}).`
    : `Back from snooze: ${note}`
}

const UNITS: readonly (readonly [readonly string[], number])[] = [
  [['s', 'sec', 'secs', 'second', 'seconds'], 1000],
  [['m', 'min', 'mins', 'minute', 'minutes'], 60_000],
  [['h', 'hr', 'hrs', 'hour', 'hours'], 3_600_000],
  [['d', 'day', 'days'], DAY_MS],
  [['w', 'week', 'weeks'], 7 * DAY_MS],
]
/** Each unit word a duration may use, with its length in milliseconds. */
const UNIT_WORDS: ReadonlyMap<string, number> = new Map(
  UNITS.flatMap(([words, ms]) => words.map((word) => [word, ms] as const)),
)
/** An ISO 8601 date and time, then a zone: `Z` or an offset. A time with no zone is refused. */
const ISO_START = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const ISO_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i

/**
 * The time a snooze ends, from `until` (an ISO 8601 time with a timezone, or epoch milliseconds) or
 * `duration` (`90s`, `30m`, `2h`, `1d`, `1w`, also `30 minutes`, `2 hours`). Exactly one of the two;
 * anything else is `invalid_input` naming what was expected.
 */
export function readSnoozeTime(
  input: { readonly until?: string | number; readonly duration?: string },
  now: number,
): number {
  const { until, duration } = input
  if ((until === undefined) === (duration === undefined)) {
    throw new SessionError('invalid_input', 'a snooze needs exactly one of until or duration')
  }
  if (duration !== undefined) {
    const match = /^(\d+)\s*([a-z]+)$/i.exec(duration.trim())
    const unit = match === null ? undefined : UNIT_WORDS.get(match[2].toLowerCase())
    if (match === null || unit === undefined) {
      throw new SessionError(
        'invalid_input',
        `duration ${JSON.stringify(duration)} is not a number and a unit such as 30m, 2h, 1d or 1w`,
      )
    }
    return now + Number(match[1]) * unit
  }
  if (typeof until === 'number') {
    if (!Number.isFinite(until))
      throw new SessionError('invalid_input', 'until is not a finite number')
    return until
  }
  const text = (until ?? '').trim()
  // A time with no zone would be read in the host's zone, which is a guess about what the person meant.
  const at = ISO_START.test(text) && ISO_ZONE.test(text) ? Date.parse(text) : Number.NaN
  if (Number.isNaN(at)) {
    throw new SessionError(
      'invalid_input',
      `until ${JSON.stringify(until)} is not an ISO 8601 time with a timezone, such as 2026-12-01T18:00:00Z or 2026-12-01T15:00-03:00`,
    )
  }
  return at
}

function readSnooze(raw: unknown, fail: (detail: string) => never): SessionSnooze {
  if (!isRecord(raw)) return fail('is not an object')
  if (!isNonBlankString(raw.sessionKey)) fail('has no sessionKey')
  if (typeof raw.until !== 'number') fail('has no until')
  if (typeof raw.requestedAt !== 'number') fail('has no requestedAt')
  if (raw.note !== undefined && typeof raw.note !== 'string')
    fail('has a note that is not a string')
  return {
    sessionKey: raw.sessionKey,
    chat: readSessionChat(raw.chat, fail),
    until: raw.until,
    requestedAt: raw.requestedAt,
    ...(typeof raw.note === 'string' ? { note: raw.note } : {}),
  }
}

/**
 * Snoozed sessions: each is kept in `file` and comes back by itself at its time with one reminder
 * sent to its chat, through `deliver`, without starting an agent run. A restart re-arms the stored
 * snoozes, and one whose time passed while the process was down fires once it starts. A reminder
 * that cannot be sent (the platform is not connected yet) is tried again, `maxAttempts` times.
 */
export function openSessionSnoozes(options: SessionSnoozesOptions): SessionSnoozes {
  const records = openJsonRecords(
    options.file,
    'snoozes',
    readSnooze,
    (snooze) => snooze.sessionKey,
  )
  const clock = options.clock ?? Date.now
  const timers: SnoozeTimers = options.timers ?? {
    set: (callback, delayMs) => setTimeout(callback, delayMs),
    clear: (handle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }
  const write = options.write ?? ((line: string) => process.stderr.write(`${line}\n`))
  const retryDelayMs = options.retryDelayMs ?? 60_000
  const maxAttempts = options.maxAttempts ?? 30
  const maxSnoozeMs = options.maxSnoozeMs ?? DEFAULT_MAX_SNOOZE_MS
  const reminderText = options.reminderText ?? snoozeReminderText
  const armed = new Map<string, unknown>()
  const attempts = new Map<string, number>()
  let running = false
  let stopped = false

  const disarm = (key: string): void => {
    const handle = armed.get(key)
    if (handle !== undefined) timers.clear(handle)
    armed.delete(key)
  }
  const arm = (key: string, delayMs: number): void => {
    disarm(key)
    if (!running) return
    armed.set(
      key,
      timers.set(
        () =>
          void due(key).catch((error: unknown) => {
            // A save that failed (a full disk): the snooze stays as the file has it, and is said.
            write(
              `session snooze: session ${key}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }),
        Math.max(0, Math.min(delayMs, MAX_TIMER_MS)),
      ),
    )
  }
  const sameSnooze = (a: SessionSnooze | undefined, b: SessionSnooze): boolean =>
    a?.requestedAt === b.requestedAt && a.until === b.until
  const due = async (key: string): Promise<void> => {
    armed.delete(key)
    const snooze = records.get(key)
    if (snooze === undefined || !running) return
    const left = snooze.until - clock()
    if (left > 0) {
      arm(key, left)
      return
    }
    let result: SnoozeDeliveryResult
    try {
      result = await options.deliver(snooze.chat, reminderText(snooze))
    } catch (error) {
      result = {
        ok: false,
        error: { code: error instanceof Error ? error.message : String(error) },
      }
    }
    // A wake, a newer snooze or a user message while the reminder was sent: that one wins.
    if (!sameSnooze(records.get(key), snooze)) return
    if (result.ok) {
      attempts.delete(key)
      await records.delete(key)
      return
    }
    const tried = (attempts.get(key) ?? 0) + 1
    if (tried >= maxAttempts) {
      attempts.delete(key)
      await records.delete(key)
      write(
        `session snooze: the reminder of session ${key} was not delivered after ${String(tried)} attempts (${result.error?.code ?? 'unknown'}); the snooze is dropped`,
      )
      return
    }
    attempts.set(key, tried)
    write(
      `session snooze: the reminder of session ${key} was not delivered (${result.error?.code ?? 'unknown'}); trying again in ${String(Math.round(retryDelayMs / 1000))} s`,
    )
    arm(key, retryDelayMs)
  }
  const remove = async (key: string): Promise<boolean> => {
    disarm(key)
    attempts.delete(key)
    return records.delete(key)
  }

  return {
    async snooze(request) {
      const now = clock()
      if (!Number.isFinite(request.until) || request.until <= now) {
        throw new SessionError(
          'invalid_input',
          `a snooze must end in the future; ${new Date(request.until).toISOString()} is not after ${new Date(now).toISOString()}`,
        )
      }
      if (request.until - now > maxSnoozeMs) {
        throw new SessionError(
          'invalid_input',
          `a snooze may last at most ${String(Math.round(maxSnoozeMs / DAY_MS))} days`,
        )
      }
      const note = request.note?.trim()
      if (note !== undefined && note.length > NOTE_LIMIT) {
        throw new SessionError(
          'invalid_input',
          `a snooze note holds at most ${String(NOTE_LIMIT)} characters`,
        )
      }
      const snooze: SessionSnooze = {
        sessionKey: request.sessionKey,
        chat: request.chat,
        until: request.until,
        requestedAt: now,
        ...(note === undefined || note === '' ? {} : { note }),
      }
      await records.set(snooze.sessionKey, snooze)
      attempts.delete(snooze.sessionKey)
      arm(snooze.sessionKey, snooze.until - now)
      return snooze
    },
    wake: (key) => remove(key),
    async userMessage(key, at) {
      const snooze = records.get(key)
      if (snooze === undefined || snooze.requestedAt >= at) return false
      return remove(key)
    },
    get: (key) => records.get(key),
    list: () => records.list().sort((a, b) => a.until - b.until),
    start() {
      if (stopped || running) return
      running = true
      const now = clock()
      for (const snooze of records.list()) arm(snooze.sessionKey, snooze.until - now)
    },
    stop() {
      stopped = true
      running = false
      for (const key of [...armed.keys()]) disarm(key)
    },
  }
}
