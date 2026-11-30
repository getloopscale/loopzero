import { type UIMessage } from 'loopzero/client'

/**
 * Conversation history, kept in the browser's `localStorage`.
 *
 * This is the simplest store that makes the sidebar real: it survives a reload and needs no server.
 * It is per browser, so it is not a place for anything you must not lose. When your app has
 * accounts, replace `loadConversations` / `saveConversations` with calls to your own API and keep
 * the rest: every other function here is pure and does not know where the list lives.
 */

export interface Conversation {
  id: string
  /** The first thing the user asked, shortened. Shown in the sidebar. */
  title: string
  /** Epoch milliseconds of the last change. The sidebar sorts by it, newest first. */
  updatedAt: number
  thread: UIMessage[]
}

export const STORAGE_KEY = 'loopzero.conversations'
const TITLE_LENGTH = 48
/** Old conversations are dropped past this count so the list cannot outgrow the storage quota. */
export const MAX_CONVERSATIONS = 50

export function newConversationId(): string {
  return crypto.randomUUID()
}

/** The text of a message: its text parts joined, without tool calls or reasoning. */
export function messageText(message: UIMessage): string {
  return message.parts
    .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim()
}

/** A sidebar title for a thread: the first user message, cut at a word boundary. */
export function titleFor(thread: readonly UIMessage[]): string {
  const first = thread.find((message) => message.role === 'user')
  const text = first ? messageText(first).replace(/\s+/g, ' ') : ''
  if (text.length === 0) return 'New chat'
  if (text.length <= TITLE_LENGTH) return text
  const cut = text.slice(0, TITLE_LENGTH)
  const lastSpace = cut.lastIndexOf(' ')
  return `${lastSpace > TITLE_LENGTH / 2 ? cut.slice(0, lastSpace) : cut}…`
}

/** Insert or replace a conversation and return the list newest first, capped at the maximum. */
export function upsertConversation(
  list: readonly Conversation[],
  id: string,
  thread: readonly UIMessage[],
  now: number,
): Conversation[] {
  const next: Conversation = { id, title: titleFor(thread), updatedAt: now, thread: [...thread] }
  return [next, ...list.filter((conversation) => conversation.id !== id)].slice(
    0,
    MAX_CONVERSATIONS,
  )
}

export function removeConversation(list: readonly Conversation[], id: string): Conversation[] {
  return list.filter((conversation) => conversation.id !== id)
}

function isConversation(value: unknown): value is Conversation {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.title === 'string' &&
    typeof candidate.updatedAt === 'number' &&
    Array.isArray(candidate.thread)
  )
}

/**
 * Read the stored list. Storage can be unavailable (private mode, blocked site data) or hold
 * something this version did not write; both mean "no history", which the chat works without.
 * Anything else is a bug and is rethrown.
 */
export function loadConversations(storage: Pick<Storage, 'getItem'>): Conversation[] {
  let raw: string | null
  try {
    raw = storage.getItem(STORAGE_KEY)
  } catch (error) {
    if (error instanceof DOMException) return []
    throw error
  }
  if (raw === null) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    if (error instanceof SyntaxError) return []
    throw error
  }
  return Array.isArray(parsed) ? parsed.filter(isConversation) : []
}

/**
 * Write the list. Returns false when the browser refused (quota reached, storage blocked) so the
 * caller can tell the user that history is not being kept, which is better than losing it silently.
 */
export function saveConversations(
  storage: Pick<Storage, 'setItem'>,
  list: readonly Conversation[],
): boolean {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(list))
    return true
  } catch (error) {
    if (error instanceof DOMException) return false
    throw error
  }
}
