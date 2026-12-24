import {
  deleteSession,
  readThreadHistoryFile,
  threadToUIMessages,
  transcriptOf,
} from 'loopzero-agents/session'

import type { ChatEntry, WorkItem } from '../../shared/bots.js'
import { appToolOf } from './apps.js'
import { readOrigin, SILENT } from './origin.js'

type Row = Record<string, unknown>
type Part = { type: string; [key: string]: unknown }

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

/** When each message was written, by the id the messages are listed under. */
function timesOf(rows: readonly Row[]): Map<string, string> {
  const times = new Map<string, string>()
  for (const row of rows) {
    if (typeof row.timestamp !== 'string') continue
    const id = isRow(row.message) && typeof row.message.id === 'string' ? row.message.id : row.uuid
    if (typeof id === 'string' && !times.has(id)) times.set(id, row.timestamp)
  }
  return times
}

/** The text of a tool result, whichever of its two shapes it was stored in. */
function resultText(output: unknown): string {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  return output
    .map((block: unknown) => (isRow(block) && typeof block.text === 'string' ? block.text : ''))
    .join('')
}

type Did = 'read' | 'remembered' | 'asked' | 'published' | 'used'

/** How many of each thing, in the owner's words. */
const PHRASES: Record<Did, (count: number) => string> = {
  read: (count) => (count === 1 ? 'read a page' : `read ${count} pages`),
  remembered: (count) => (count === 1 ? 'remembered a fact' : `remembered ${count} facts`),
  asked: (count) => (count === 1 ? 'asked a teammate' : `asked teammates ${count} times`),
  published: (count) => (count === 1 ? 'published a post' : `published ${count} posts`),
  used: (count) => (count === 1 ? 'used an app' : `used apps ${count} times`),
}

/** What a finished tool call did. A tool without a line here is not shown to the owner. */
function workOf(part: Part): { did: Did; item: WorkItem } | undefined {
  if (part.type !== 'dynamic-tool' || part.state !== 'output-available') return undefined
  const input = isRow(part.input) ? part.input : {}
  const said = (key: string) => (typeof input[key] === 'string' ? input[key] : '')
  const id = String(part.toolCallId)
  switch (part.toolName) {
    case 'web_fetch':
      return { did: 'read', item: { id, label: said('url'), href: said('url') } }
    case 'remember':
      return { did: 'remembered', item: { id, label: said('fact') } }
    case 'ask_teammate':
      return { did: 'asked', item: { id, label: said('question'), detail: said('name') } }
    case 'publish_post': {
      const post = /posts\/([a-z0-9-]+)/.exec(resultText(part.output))?.[1]
      if (post === undefined) return undefined
      return { did: 'published', item: { id, label: said('title'), href: `/api/posts/${post}` } }
    }
    default: {
      const used = appToolOf(String(part.toolName))
      if (used === undefined) return undefined
      return { did: 'used', item: { id, label: used.tool, detail: used.app } }
    }
  }
}

/** `Read 3 pages, published a post`. */
function summaryOf(work: readonly { did: Did }[]): string {
  const counts = new Map<Did, number>()
  for (const { did } of work) counts.set(did, (counts.get(did) ?? 0) + 1)
  const text = [...counts].map(([did, count]) => PHRASES[did](count)).join(', ')
  return text.replace(/^./, (letter) => letter.toUpperCase())
}

/** The stored turns as the entries the screen shows. */
export function toEntries(rows: readonly Row[]): ChatEntry[] {
  const times = timesOf(rows)
  const entries: ChatEntry[] = []
  let origin: ReturnType<typeof readOrigin>['origin']

  for (const message of threadToUIMessages(rows)) {
    const at = times.get(message.id)
    const when = at === undefined ? {} : { at }
    const parts = message.parts as readonly Part[]
    const text = parts
      .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
      .join('\n\n')
      .trim()

    if (message.role === 'user') {
      const read = readOrigin(text)
      origin = read.origin
      if (read.text === '') continue
      if (origin === undefined) entries.push({ id: message.id, from: 'person', text, ...when })
      else if (origin.kind === 'bot') {
        const { name } = origin
        entries.push({ id: message.id, from: 'teammate', name, text: read.text, ...when })
      }
      // The prompt of a routine or of the room is the app talking to the bot; the owner reads the answer.
      continue
    }

    // What was said in the room is read there.
    if (origin?.kind === 'room') continue

    const work = parts.flatMap((part) => workOf(part) ?? [])
    if (work.length > 0) {
      const items = work.map(({ item }) => item)
      entries.push({
        id: `${message.id}-work`,
        from: 'work',
        summary: summaryOf(work),
        items,
        ...when,
      })
    }
    const said = text.replaceAll(SILENT, '').trim()
    if (said !== '') {
      const asked = origin?.kind === 'routine' ? { routine: origin.name } : {}
      entries.push({ id: message.id, from: 'bot', text: said, ...when, ...asked })
    }
  }
  return entries
}

export function readRows(sessionId: string): readonly Row[] {
  // A line cut short by a crash costs that line, not the conversation.
  const file = transcriptOf(sessionId, process.cwd())
  const history = readThreadHistoryFile(file, { skipMalformed: true })
  if (history.state === 'unreadable') {
    throw new Error(`The conversation could not be read: ${history.reason ?? 'unknown reason'}`)
  }
  return history.messages
}

/** What the tool call `toolUseId` was asked to do. */
export function inputOf(rows: readonly Row[], toolUseId: string): Row {
  for (const message of threadToUIMessages(rows)) {
    for (const part of message.parts as readonly Part[]) {
      if (part.toolCallId === toolUseId && isRow(part.input)) return part.input
    }
  }
  return {}
}

export async function deleteConversation(sessionId: string): Promise<void> {
  if (readRows(sessionId).length === 0) return
  await deleteSession(sessionId, { cwd: process.cwd(), force: true })
}
