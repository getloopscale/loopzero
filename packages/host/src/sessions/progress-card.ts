import { isRecord, openJsonRecords } from './json-records.js'
import { SessionError } from './session-error.js'

export type ProgressStepStatus = 'pending' | 'in_progress' | 'completed'

export interface ProgressStep {
  readonly step: string
  readonly status: ProgressStepStatus
}

/** A session's progress card: an ordered plan and a short note. Each write replaces the whole card. */
export interface ProgressCard {
  readonly plan: readonly ProgressStep[]
  readonly markdown: string
  readonly updatedAt: number
}

/** What one write asks for, checked; `clear` when it carries no step and no visible note. */
export type ProgressCardInput =
  | { readonly kind: 'write'; readonly plan: readonly ProgressStep[]; readonly markdown: string }
  | { readonly kind: 'clear' }

export const MAX_PROGRESS_STEPS = 50
export const MAX_PROGRESS_STEP_BYTES = 512
export const MAX_PROGRESS_NOTE_BYTES = 8192

const STATUSES: readonly ProgressStepStatus[] = ['pending', 'in_progress', 'completed']

/** Invisible and bidirectional control characters, and C0 controls other than tab and newline. */
const HIDDEN_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- the controls are what this pattern removes
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

/** `text` without invisible and bidirectional controls, which could hide or reorder what a reader sees. */
export function stripHiddenCharacters(text: string): string {
  return text.replace(HIDDEN_CHARACTERS, '')
}

/**
 * Check one `progress_card` write, as OpenClaw's tool does: up to 50 steps of non-empty text, each
 * at most 512 UTF-8 bytes, `pending`, `in_progress` or `completed`, at most one `in_progress`, and a
 * note of at most 8192 bytes. Hidden characters are removed first. No step and a blank note is a
 * clear. Anything else is `invalid_progress_card` naming the rule.
 */
export function readProgressCardInput(raw: {
  readonly plan?: unknown
  readonly markdown?: unknown
}): ProgressCardInput {
  const fail = (detail: string): never => {
    throw new SessionError('invalid_progress_card', detail)
  }
  const markdown = raw.markdown === undefined ? '' : raw.markdown
  if (typeof markdown !== 'string') return fail('markdown must be a string')
  const plan = raw.plan === undefined ? [] : raw.plan
  if (!Array.isArray(plan)) return fail('plan must be a list of { step, status }')
  if (plan.length > MAX_PROGRESS_STEPS)
    return fail(`a plan holds at most ${String(MAX_PROGRESS_STEPS)} steps`)
  const steps = plan.map((entry: unknown, index): ProgressStep => {
    if (!isRecord(entry)) return fail(`plan step ${String(index + 1)} is not an object`)
    const text = typeof entry.step === 'string' ? stripHiddenCharacters(entry.step).trim() : ''
    if (text === '') return fail(`plan step ${String(index + 1)} has no step text`)
    if (bytes(text) > MAX_PROGRESS_STEP_BYTES) {
      return fail(
        `plan step ${String(index + 1)} is longer than ${String(MAX_PROGRESS_STEP_BYTES)} bytes`,
      )
    }
    if (!STATUSES.includes(entry.status as ProgressStepStatus)) {
      return fail(
        `plan step ${String(index + 1)} has status ${JSON.stringify(entry.status)}; use pending, in_progress or completed`,
      )
    }
    return { step: text, status: entry.status as ProgressStepStatus }
  })
  if (steps.filter((step) => step.status === 'in_progress').length > 1) {
    return fail('at most one plan step may be in_progress')
  }
  const note = stripHiddenCharacters(markdown)
  if (bytes(note) > MAX_PROGRESS_NOTE_BYTES)
    return fail(`markdown is longer than ${String(MAX_PROGRESS_NOTE_BYTES)} bytes`)
  if (steps.length === 0 && note.trim() === '') return { kind: 'clear' }
  return { kind: 'write', plan: steps, markdown: note }
}

/** Sessions' progress cards, kept in a file and read back after a restart. */
export interface ProgressCards {
  /** Replace the session's card, or clear it; resolves to the card kept, `undefined` once cleared. */
  write(sessionKey: string, input: ProgressCardInput): Promise<ProgressCard | undefined>
  read(sessionKey: string): ProgressCard | undefined
  /** Remove the card (a full reset of the session); `false` when it had none. */
  clear(sessionKey: string): Promise<boolean>
  /** Called with each change of the session's card; returns the unsubscribe. */
  subscribe(sessionKey: string, listener: (card: ProgressCard | undefined) => void): () => void
}

interface StoredCard extends ProgressCard {
  readonly sessionKey: string
}

function readStoredCard(raw: unknown, fail: (detail: string) => never): StoredCard {
  if (!isRecord(raw) || typeof raw.sessionKey !== 'string') return fail('has no sessionKey')
  if (typeof raw.updatedAt !== 'number') fail('has no updatedAt')
  let input: ProgressCardInput
  try {
    input = readProgressCardInput({ plan: raw.plan, markdown: raw.markdown })
  } catch (error) {
    return fail((error as Error).message)
  }
  if (input.kind === 'clear') return fail('holds an empty card')
  return {
    sessionKey: raw.sessionKey,
    plan: input.plan,
    markdown: input.markdown,
    updatedAt: raw.updatedAt,
  }
}

/**
 * The durable progress card of each session (OpenClaw's `progress_card`): the latest write is the
 * source of truth, kept in `file`, so a surface reads the card back rather than rebuilding it from
 * tool events. Subscribers (a progress draft in a chat) see each change.
 */
export function openProgressCards(options: {
  readonly file: string
  readonly clock?: () => number
}): ProgressCards {
  const records = openJsonRecords(options.file, 'cards', readStoredCard, (card) => card.sessionKey)
  const clock = options.clock ?? Date.now
  const listeners = new Map<string, Set<(card: ProgressCard | undefined) => void>>()
  const notify = (key: string, card: ProgressCard | undefined): void => {
    for (const listener of listeners.get(key) ?? []) listener(card)
  }
  const strip = (card: StoredCard): ProgressCard => ({
    plan: card.plan,
    markdown: card.markdown,
    updatedAt: card.updatedAt,
  })
  return {
    async write(key, input) {
      if (input.kind === 'clear') {
        await records.delete(key)
        notify(key, undefined)
        return undefined
      }
      const card: StoredCard = {
        sessionKey: key,
        plan: input.plan,
        markdown: input.markdown,
        updatedAt: clock(),
      }
      await records.set(key, card)
      notify(key, strip(card))
      return strip(card)
    },
    read(key) {
      const card = records.get(key)
      return card === undefined ? undefined : strip(card)
    },
    async clear(key) {
      const removed = await records.delete(key)
      if (removed) notify(key, undefined)
      return removed
    },
    subscribe(key, listener) {
      const set = listeners.get(key) ?? new Set()
      set.add(listener)
      listeners.set(key, set)
      return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(key)
      }
    },
  }
}
