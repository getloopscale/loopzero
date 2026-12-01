import type { ProgressCard, ProgressStepStatus } from './progress-card.js'

/** One tool call as the draft shows it. */
export interface ProgressToolRow {
  readonly callId: string
  readonly name: string
  readonly detail?: string
  readonly state: 'running' | 'done' | 'failed'
}

/** Everything a draft renders. */
export interface ProgressDraftState {
  readonly label: string
  /** The newest status or preamble line, shown under the label. */
  readonly headline?: string
  readonly card?: ProgressCard
  /** Every tool call of the turn, oldest first. */
  readonly tools: readonly ProgressToolRow[]
  /** Set once the turn ended: the draft becomes its summary. */
  readonly finished?: { readonly failed: boolean }
}

export interface ProgressDraftLimits {
  /** Tool rows shown while the turn runs, newest kept. Default: 8. */
  readonly maxLines?: number
  /** Longest line, in characters. Default: 120. */
  readonly maxLineChars?: number
  /** Longest message, in characters: the platform's limit. Default: 4000. */
  readonly maxChars?: number
}

const STEP_MARK: Readonly<Record<ProgressStepStatus, string>> = {
  completed: '✅',
  in_progress: '▸',
  pending: '▢',
}
const TOOL_MARK: Readonly<Record<ProgressToolRow['state'], string>> = {
  running: '…',
  done: '✓',
  failed: '✗',
}
const ELLIPSIS = '…'
/** The characters of `text` by code point, so a cut never splits a surrogate pair. */
const codePoints = (text: string): string[] => Array.from(text)

/** `text` cut to `max` characters with an ellipsis in the middle, so a path's or command's end stays visible. */
export function shortenMiddle(text: string, max: number): string {
  const chars = codePoints(text)
  if (chars.length <= max) return text
  if (max <= 1) return ELLIPSIS
  const tail = Math.ceil((max - 1) / 2)
  const head = max - 1 - tail
  return `${chars.slice(0, head).join('')}${ELLIPSIS}${chars.slice(chars.length - tail).join('')}`
}

/** `text` cut to `max` characters at a word, for prose. */
function shortenWords(text: string, max: number): string {
  const chars = codePoints(text)
  if (chars.length <= max) return text
  const cut = chars.slice(0, Math.max(1, max - 1)).join('')
  const space = cut.lastIndexOf(' ')
  return `${space > max / 2 ? cut.slice(0, space) : cut}${ELLIPSIS}`
}

/** `line` without anything between `<` and `>`: the note's HTML tags. */
function withoutTags(line: string): string {
  let out = ''
  let inTag = false
  for (const char of line) {
    if (char === '<') inTag = true
    else if (char === '>' && inTag) inTag = false
    else if (!inTag) out += char
  }
  return out
}

/** `line` with each `[text](target)` and `![text](target)` replaced by its text. */
function withoutLinks(line: string): string {
  let out = ''
  let at = 0
  while (at < line.length) {
    const open = line.indexOf('[', at)
    const close = open < 0 ? -1 : line.indexOf('](', open)
    const end = close < 0 ? -1 : line.indexOf(')', close)
    if (open < 0 || close < 0 || end < 0) return out + line.slice(at)
    const bang = open > at && line[open - 1] === '!' ? 1 : 0
    out += line.slice(at, open - bang) + line.slice(open + 1, close)
    at = end + 1
  }
  return out
}

/** Block markers a line may start with: heading, quote, list bullet, task box, numbered item. */
const LINE_MARKERS = [/^#{1,6}\s+/, /^>\s?/, /^[-*+]\s+/, /^\[[ xX]\]\s+/, /^\d+[.)]\s+/]

/** A Markdown note as readable plain text: no markup, no HTML, one line per paragraph line. */
export function readableNote(markdown: string): string {
  return withoutTags(markdown.replace(/```[\s\S]*?```/g, ''))
    .split('\n')
    .map((line) => {
      let rest = line.trimStart()
      for (const marker of LINE_MARKERS) rest = rest.replace(marker, '')
      return withoutLinks(rest)
        .replace(/[*_~`]+/g, '')
        .trim()
    })
    .filter((line) => line !== '')
    .join('\n')
}

const countOf = (card: ProgressCard): string => {
  const done = card.plan.filter((step) => step.status === 'completed').length
  return `${String(done)}/${String(card.plan.length)}`
}

function toolLine(row: ProgressToolRow, width: number): string {
  const lead = `${TOOL_MARK[row.state]} ${row.name}`
  if (row.detail === undefined || row.detail === '') return shortenMiddle(lead, width)
  const room = width - codePoints(lead).length - 1
  return room < 8 ? shortenMiddle(lead, width) : `${lead} ${shortenMiddle(row.detail, room)}`
}

/** Tool names with their counts, in first-use order: `read_file ×2, web_fetch`. */
function toolSummary(tools: readonly ProgressToolRow[]): string {
  const counts = new Map<string, number>()
  for (const row of tools) counts.set(row.name, (counts.get(row.name) ?? 0) + 1)
  return [...counts]
    .map(([name, count]) => (count === 1 ? name : `${name} ×${String(count)}`))
    .join(', ')
}

/**
 * The draft's text: a label line (with the plan's completion count), the headline, the plan as a
 * checklist, the note as plain text, and a rolling log of the newest tool calls. Once finished, the
 * summary instead: how the turn ended, the plan, the note, and the tools it used with their counts.
 * Lines are cut to `maxLineChars` and the whole to `maxChars`, dropping tool rows before anything else.
 */
export function renderProgressDraft(
  state: ProgressDraftState,
  limits: ProgressDraftLimits = {},
): string {
  const maxLines = limits.maxLines ?? 8
  const width = limits.maxLineChars ?? 120
  const maxChars = limits.maxChars ?? 4000
  const card = state.card
  const failedTools = state.tools.filter((row) => row.state === 'failed').length
  const facts = [
    ...(card === undefined || card.plan.length === 0 ? [] : [`${countOf(card)} steps`]),
    ...(state.tools.length === 0
      ? []
      : [`${String(state.tools.length)} tool call${state.tools.length === 1 ? '' : 's'}`]),
    ...(failedTools === 0 ? [] : [`${String(failedTools)} failed`]),
  ]
  const ending = state.finished?.failed === true ? 'Stopped with an error' : 'Done'
  const title = state.finished === undefined ? state.label : ending
  const head = [shortenWords([title, ...facts].join(' · '), width)]
  if (
    state.finished === undefined &&
    state.headline !== undefined &&
    state.headline.trim() !== ''
  ) {
    head.push(shortenWords(state.headline.replace(/\s+/g, ' ').trim(), width))
  }
  const plan = (card?.plan ?? []).map((step) =>
    shortenWords(`${STEP_MARK[step.status]} ${step.step}`, width),
  )
  const note =
    card === undefined
      ? []
      : readableNote(card.markdown)
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => shortenWords(line, width))
  const used =
    state.tools.length === 0 ? [] : [shortenWords(`Tools: ${toolSummary(state.tools)}`, width)]
  const tools =
    state.finished === undefined
      ? state.tools.slice(-maxLines).map((row) => toolLine(row, width))
      : used
  const compose = (toolRows: readonly string[], noteRows: readonly string[]): string =>
    [...head, ...plan, ...noteRows, ...toolRows].join('\n')
  let rows = tools
  let noteRows = note
  let text = compose(rows, noteRows)
  while (codePoints(text).length > maxChars && rows.length > 0) {
    rows = rows.slice(1)
    text = compose(rows, noteRows)
  }
  while (codePoints(text).length > maxChars && noteRows.length > 0) {
    noteRows = noteRows.slice(0, -1)
    text = compose(rows, noteRows)
  }
  return codePoints(text).length > maxChars
    ? `${codePoints(text)
        .slice(0, maxChars - 1)
        .join('')}${ELLIPSIS}`
    : text
}

/** What a send or an edit reports: `loopzero-gateway`'s `SendResult` has this shape. */
export interface DraftSendResult {
  readonly ok: boolean
  readonly messageId?: string
  readonly error?: { readonly code: string; readonly message?: string }
}

/** The timer a draft runs on; `setTimeout` and `clearTimeout` by default. */
export interface DraftTimers {
  set(callback: () => void, delayMs: number): unknown
  clear(handle: unknown): void
}

export interface ProgressDraftOptions extends ProgressDraftLimits {
  /** Send the draft's first text as a new message of the chat. */
  readonly send: (text: string) => Promise<DraftSendResult>
  /** Replace the text of the draft's message. */
  readonly edit: (messageId: string, text: string) => Promise<DraftSendResult>
  /** The label line while the turn runs. Default: `Working`. */
  readonly label?: string
  /** The card already saved for the session, shown from the start. */
  readonly card?: ProgressCard
  /** How long after the first work the draft appears, so a quick turn shows none. Default: 1500. */
  readonly startDelayMs?: number
  /** The shortest time between two edits; changes in between are folded into one. Default: 1000. */
  readonly minEditIntervalMs?: number
  /** Called once when a send or an edit fails; the draft then stops updating. */
  readonly onError?: (error: { readonly code: string; readonly message?: string }) => void
  readonly timers?: DraftTimers
  readonly clock?: () => number
}

/** One chat message that shows a running turn's progress and is edited as it moves. */
export interface ProgressDraft {
  toolStarted(callId: string, name: string, detail?: string): void
  toolFinished(callId: string, failed: boolean): void
  /** A status or preamble line: the headline under the label. */
  headline(text: string): void
  /** The session's progress card changed (or was cleared). */
  card(card: ProgressCard | undefined): void
  /**
   * The turn ended: once every edit in flight settled, the message (if one was sent) becomes the
   * turn's summary. A turn that ended before the draft appeared sends nothing.
   */
  finish(outcome: { readonly failed: boolean }): Promise<void>
  /** The id of the draft's message, once sent. */
  readonly messageId: string | undefined
}

/**
 * A progress draft over a chat that can edit messages, as OpenClaw's progress mode keeps one status
 * message: it appears once real work (a tool call, a plan) has run for `startDelayMs`, then is edited
 * as tool calls start and finish and plan steps move, at most once per `minEditIntervalMs` with one
 * edit in flight and the latest text winning, and ends as the turn's summary. A failed send or edit
 * stops the draft; the turn's answer is the app's and is never sent from here.
 */
export function createProgressDraft(options: ProgressDraftOptions): ProgressDraft {
  const timers: DraftTimers = options.timers ?? {
    set: (callback, delayMs) => setTimeout(callback, delayMs),
    clear: (handle) => {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }
  const clock = options.clock ?? Date.now
  const startDelayMs = options.startDelayMs ?? 1500
  const minEditIntervalMs = options.minEditIntervalMs ?? 1000
  const limits: ProgressDraftLimits = {
    ...(options.maxLines === undefined ? {} : { maxLines: options.maxLines }),
    ...(options.maxLineChars === undefined ? {} : { maxLineChars: options.maxLineChars }),
    ...(options.maxChars === undefined ? {} : { maxChars: options.maxChars }),
  }
  const tools: ProgressToolRow[] = []
  let card = options.card
  let headline: string | undefined
  let finished: { failed: boolean } | undefined
  let messageId: string | undefined
  let shown: string | undefined
  let broken = false
  let startTimer: unknown
  let editTimer: unknown
  let lastEditAt = 0
  let inFlight: Promise<void> = Promise.resolve()
  let busy = false

  const text = (): string =>
    renderProgressDraft(
      {
        label: options.label ?? 'Working',
        tools,
        ...(headline === undefined ? {} : { headline }),
        ...(card === undefined ? {} : { card }),
        ...(finished === undefined ? {} : { finished }),
      },
      limits,
    )
  const fail = (result: DraftSendResult): void => {
    broken = true
    options.onError?.(result.error ?? { code: 'unknown' })
  }
  const deliver = (): void => {
    if (broken || messageId === undefined || busy) return
    const next = text()
    if (next === shown) return
    busy = true
    lastEditAt = clock()
    inFlight = options
      .edit(messageId, next)
      .then(
        (result) => {
          if (result.ok) shown = next
          else fail(result)
        },
        (error: unknown) => {
          fail({ ok: false, error: { code: 'edit_threw', message: (error as Error).message } })
        },
      )
      .finally(() => {
        busy = false
        // A change made while this edit was in flight goes out next.
        if (finished === undefined) schedule()
      })
  }
  const schedule = (): void => {
    if (broken || finished !== undefined) return
    if (messageId === undefined) {
      startTimer ??= timers.set(appear, startDelayMs)
      return
    }
    if (busy || editTimer !== undefined) return
    const wait = lastEditAt + minEditIntervalMs - clock()
    if (wait <= 0) {
      deliver()
      return
    }
    editTimer = timers.set(() => {
      editTimer = undefined
      deliver()
    }, wait)
  }
  const appear = (): void => {
    if (broken || finished !== undefined || messageId !== undefined) return
    const first = text()
    busy = true
    lastEditAt = clock()
    inFlight = options
      .send(first)
      .then(
        (result) => {
          if (!result.ok || result.messageId === undefined || result.messageId === '') {
            fail(result.ok ? { ok: false, error: { code: 'no_message_id' } } : result)
            return
          }
          messageId = result.messageId
          shown = first
        },
        (error: unknown) => {
          fail({ ok: false, error: { code: 'send_threw', message: (error as Error).message } })
        },
      )
      .finally(() => {
        busy = false
        if (finished === undefined) schedule()
      })
  }
  const changed = (): void => {
    schedule()
  }

  return {
    toolStarted(callId, name, detail) {
      tools.push({
        callId,
        name,
        state: 'running',
        ...(detail === undefined || detail === '' ? {} : { detail }),
      })
      changed()
    },
    toolFinished(callId, failedCall) {
      const at = tools.findIndex((row) => row.callId === callId && row.state === 'running')
      const row = tools.at(at)
      if (at < 0 || row === undefined) return
      tools[at] = { ...row, state: failedCall ? 'failed' : 'done' }
      changed()
    },
    headline(line) {
      headline = line
      // A headline alone is not work: it shows once the draft exists, and never starts one.
      if (messageId !== undefined) changed()
    },
    card(next) {
      card = next
      // A plan is the agent saying the turn has several steps: it shows at once, not after the delay
      // that keeps a quick turn's tool calls quiet.
      if (messageId === undefined && !busy && next !== undefined && next.plan.length > 0) {
        if (startTimer !== undefined) timers.clear(startTimer)
        startTimer = undefined
        appear()
        return
      }
      changed()
    },
    async finish(outcome) {
      if (finished !== undefined) return
      finished = { failed: outcome.failed }
      if (startTimer !== undefined) timers.clear(startTimer)
      if (editTimer !== undefined) timers.clear(editTimer)
      editTimer = undefined
      await inFlight
      if (broken || messageId === undefined) return
      const summary = text()
      if (summary === shown) return
      const result = await options.edit(messageId, summary).catch(
        (error: unknown): DraftSendResult => ({
          ok: false,
          error: { code: 'edit_threw', message: (error as Error).message },
        }),
      )
      if (result.ok) shown = summary
      else fail(result)
    },
    get messageId() {
      return messageId
    },
  }
}
