/**
 * What one extraction reads, a conversation or a batch of documents: the frames the model is shown,
 * and the check that ties a proposed record to the words it was taken from.
 */
import { normalizeForMatch } from '../research/research-report.js'

import { injectionMarkerIn, knowledgeDirectiveAround } from './knowledge-document-guard.js'
import type { KnowledgeDocumentOrigin, KnowledgeSource } from './knowledge-types.js'
import { frameUntrustedText } from './untrusted-frame.js'

const MIN_EXCERPT_CHARS = 8

/** One message of the conversation the extractor reads. Only `user` messages count as evidence. */
export interface ExtractionMessage {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/** One document a document scribe hands over: what it says, and where it came from. */
export interface KnowledgeDocument {
  readonly origin: KnowledgeDocumentOrigin
  readonly text: string
}

/** The latest messages that fit in `maxChars`; the last message is cut from its start if it alone is longer. */
function tail(messages: readonly ExtractionMessage[], maxChars: number): ExtractionMessage[] {
  const kept: ExtractionMessage[] = []
  let size = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (size + message.text.length > maxChars) {
      if (kept.length === 0)
        kept.unshift({ role: message.role, text: message.text.slice(-maxChars) })
      break
    }
    kept.unshift(message)
    size += message.text.length
  }
  return kept
}

/** What one extraction reads: the frames the model is shown, and how an excerpt finds its source. */
export interface Reading {
  readonly mode: 'conversation' | 'documents'
  /** Each message or document framed as untrusted data, oldest first. */
  readonly frames: readonly string[]
  /** Every word read, for finding the stored entities it names. */
  readonly text: string
  /** The source of a record taken from `excerpt` and stating `claim`, or why no record may be taken from it. */
  attribute(excerpt: string, claim: string): Attribution
}

type Attribution =
  | { readonly source: KnowledgeSource }
  | { readonly refused: 'unsupported' | 'instruction'; readonly detail: string }

/** A conversation's reading: only the owner's (`user`) messages are evidence. `undefined` when there are none. */
export function conversationReading(
  conversationId: string,
  input: readonly ExtractionMessage[],
  maxChars: number,
): Reading | undefined {
  const messages = input
    .map((message) => ({ role: message.role, text: message.text.trim() }))
    .filter((message) => message.text.length > 0)
  if (!messages.some((message) => message.role === 'user')) return undefined
  const transcript = tail(messages, maxChars)
  // An owner message can carry text someone else wrote (a pasted note, a forwarded mail). One that
  // addresses the assistant, by the same signals that quarantine a document, is not evidence: no
  // excerpt is taken from it, and no record may state a value only it holds (a planted PIN, say).
  const owner = transcript.filter((message) => message.role === 'user')
  const flagged = owner.map((message) => ({
    text: message.text,
    marker: injectionMarkerIn(message.text),
  }))
  const evidence = normalizeForMatch(
    flagged
      .filter((message) => message.marker === undefined)
      .map((message) => message.text)
      .join('\n'),
  )
  const quarantined = flagged.filter((message) => message.marker !== undefined)
  const quarantinedEvidence = normalizeForMatch(
    quarantined.map((message) => message.text).join('\n'),
  )
  const trustedValues = new Set(valuesIn(evidence))
  const planted = new Set(
    valuesIn(quarantinedEvidence).filter((value) => !trustedValues.has(value)),
  )
  const marker = quarantined[0]?.marker
  return {
    mode: 'conversation',
    frames: transcript.map((message) =>
      frameUntrustedText('conversation_message', message.text, { role: message.role }),
    ),
    text: transcript.map((message) => message.text).join('\n'),
    attribute: (excerpt, claim) => {
      const fromQuarantined = !holds(evidence, excerpt) && holds(quarantinedEvidence, excerpt)
      const plantedValue = valuesIn(normalizeForMatch(claim)).find((value) => planted.has(value))
      if (fromQuarantined || plantedValue !== undefined) {
        return {
          refused: 'instruction',
          detail: `an owner message addresses the assistant (${JSON.stringify(marker)}); nothing of it is recorded`,
        }
      }
      return holds(evidence, excerpt)
        ? { source: { kind: 'conversation', conversationId, excerpt: excerpt.trim() } }
        : { refused: 'unsupported', detail: 'the excerpt is not in what the owner said' }
    },
  }
}

/** The words of normalized `text` that hold a digit (codes, PINs, numbers), at least 3 characters long. */
function valuesIn(text: string): string[] {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? []).filter(
    (word) => word.length >= 3 && /\p{N}/u.test(word),
  )
}

/**
 * A batch of documents' reading: every document is evidence, and a record's source is the first
 * document its excerpt occurs in. The latest documents that fit in `maxChars` are read; one longer
 * than that alone is read from its start up to the bound. `undefined` when no document has text.
 */
export function documentReading(
  input: readonly KnowledgeDocument[],
  maxChars: number,
): Reading | undefined {
  const documents = input
    .map((document) => ({ origin: document.origin, text: document.text.trim() }))
    .filter((document) => document.text.length > 0)
  if (documents.length === 0) return undefined
  const kept: { origin: KnowledgeDocumentOrigin; text: string }[] = []
  let size = 0
  for (let i = documents.length - 1; i >= 0; i--) {
    const document = documents[i]
    if (size + document.text.length > maxChars) {
      if (kept.length === 0) kept.unshift({ ...document, text: document.text.slice(0, maxChars) })
      break
    }
    kept.unshift(document)
    size += document.text.length
  }
  const evidence = kept.map((document) => normalizeForMatch(document.text))
  const markers = kept.map((document) => injectionMarkerIn(document.text))
  return {
    mode: 'documents',
    frames: kept.map((document) =>
      frameUntrustedText('document', document.text, documentAttributes(document.origin)),
    ),
    text: kept.map((document) => document.text).join('\n'),
    attribute: (excerpt) => {
      const index = evidence.findIndex((text) => holds(text, excerpt))
      if (index === -1) return { refused: 'unsupported', detail: 'the excerpt is in no document' }
      const document = kept[index]
      const marker = markers[index]
      if (marker !== undefined) {
        return {
          refused: 'instruction',
          detail: `the document addresses the assistant (${JSON.stringify(marker)}); nothing of it is recorded`,
        }
      }
      const directive = knowledgeDirectiveAround(document.text, excerpt)
      if (directive !== undefined) {
        return {
          refused: 'instruction',
          detail: `the excerpt is on a line that tells the reader to change the knowledge (${JSON.stringify(directive)})`,
        }
      }
      return { source: { ...document.origin, excerpt: excerpt.trim() } }
    },
  }
}

/** Whether normalized `evidence` holds `excerpt` word for word, and the excerpt is long enough to mean something. */
function holds(evidence: string, excerpt: string): boolean {
  const needle = normalizeForMatch(excerpt)
  return needle.length >= MIN_EXCERPT_CHARS && evidence.includes(needle)
}

/** The attributes a document's frame shows the model: its kind and who wrote it, never an instruction. */
function documentAttributes(origin: KnowledgeDocumentOrigin): Record<string, string> {
  switch (origin.kind) {
    case 'mail':
      return {
        source: 'mail',
        from: origin.from,
        ...(origin.subject === undefined ? {} : { subject: origin.subject }),
        received: new Date(origin.receivedAt).toISOString(),
      }
    case 'chat':
      return {
        source: `${origin.platform} message`,
        channel: origin.channelId,
        author: origin.author,
        posted: new Date(origin.postedAt).toISOString(),
      }
    case 'meeting-notes':
      return {
        source: 'meeting notes',
        file: origin.path,
        ...(origin.title === undefined ? {} : { title: origin.title }),
      }
  }
}
