import { isNonBlankString, isRecord, openJsonRecords } from './json-records.js'
import { SessionError } from './session-error.js'

/** The longest title a session takes, in characters. */
export const MAX_SESSION_TITLE_LENGTH = 120

/** What the operator set on one stored conversation: a title of its own and whether it is archived. */
export interface SessionLabel {
  readonly sessionId: string
  readonly title?: string
  readonly archived?: boolean
}

/** The change `label` makes. A `title` of `null` removes the title; an absent key leaves it as it was. */
export interface SessionLabelChange {
  readonly title?: string | null
  readonly archived?: boolean
}

/**
 * Titles and archive flags for stored conversations, kept in one file beside the app's state, so a
 * rename or an archive outlives a restart. The conversations themselves are never touched: archiving
 * hides one from the default list and keeps its transcript.
 */
export interface SessionLabels {
  get(sessionId: string): SessionLabel | undefined
  list(): readonly SessionLabel[]
  /** Apply `change` to `sessionId` and keep it. A blank or too long title is `invalid_input`. */
  label(sessionId: string, change: SessionLabelChange): Promise<SessionLabel>
}

function readLabel(raw: unknown, fail: (detail: string) => never): SessionLabel {
  if (!isRecord(raw)) return fail('is not an object')
  if (!isNonBlankString(raw.sessionId)) fail('has no sessionId')
  if (raw.title !== undefined && !isNonBlankString(raw.title))
    fail('has a title that is not a string')
  if (raw.archived !== undefined && typeof raw.archived !== 'boolean')
    fail('has an archived that is not a boolean')
  return raw as unknown as SessionLabel
}

function readTitle(title: string): string {
  const trimmed = title.trim()
  if (trimmed === '' || trimmed.length > MAX_SESSION_TITLE_LENGTH)
    throw new SessionError(
      'invalid_input',
      `a session title takes 1 to ${String(MAX_SESSION_TITLE_LENGTH)} characters, got ${String(trimmed.length)}`,
    )
  return trimmed
}

/** Open the labels kept in `file` (read now, so a bad file stops the start); an absent file holds none. */
export function openSessionLabels(file: string): SessionLabels {
  const records = openJsonRecords(file, 'labels', readLabel, (label) => label.sessionId)
  return {
    get: (sessionId) => records.get(sessionId),
    list: () => records.list(),
    async label(sessionId, change) {
      if (sessionId.trim() === '')
        throw new SessionError('invalid_input', 'a session id is required')
      const held = records.get(sessionId)
      let title = held?.title
      if (change.title === null) title = undefined
      else if (change.title !== undefined) title = readTitle(change.title)
      const archived = change.archived ?? held?.archived
      const next: SessionLabel = {
        sessionId,
        ...(title === undefined ? {} : { title }),
        ...(archived === true ? { archived } : {}),
      }
      if (next.title === undefined && next.archived === undefined) {
        if (held !== undefined) await records.delete(sessionId)
        return next
      }
      await records.set(sessionId, next)
      return next
    },
  }
}
