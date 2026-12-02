/**
 * The records of the knowledge store and the errors it raises. Three record types, all kept in one
 * file:
 *
 * - an entity is someone or something the owner talks about, found by its name or an alias;
 * - a fact is one statement about one entity. A newer fact may replace an older one; the older one
 *   stays in the file, marked as replaced, so the history of what was believed is kept;
 * - a commitment is a promise between the owner and one entity, in one direction (the owner owes
 *   it, or it is owed to the owner), open until it is marked done.
 *
 * Every fact and commitment carries its {@link KnowledgeSource}: the conversation or page it came
 * from, and when it was recorded.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

export const KNOWLEDGE_ENTITY_KINDS = [
  'person',
  'organization',
  'project',
  'place',
  'other',
] as const
export type KnowledgeEntityKind = (typeof KNOWLEDGE_ENTITY_KINDS)[number]

/**
 * What a claim about an entity is: `fact` (a role, an employer, a place, a relationship),
 * `preference` (what someone likes or wants), `decision` (a choice that was made, such as a tool or
 * a vendor) or `event` (something that happened).
 */
export const KNOWLEDGE_CLAIM_KINDS = ['fact', 'preference', 'decision', 'event'] as const
export type KnowledgeClaimKind = (typeof KNOWLEDGE_CLAIM_KINDS)[number]

/**
 * Where a record came from. `excerpt` is the words it was taken from, as they were said or written,
 * so a person can check the record against its origin.
 */
export type KnowledgeSource =
  | {
      readonly kind: 'conversation'
      /** The conversation (session or thread) the record was made in. */
      readonly conversationId: string
      readonly excerpt?: string
    }
  | {
      readonly kind: 'url'
      readonly url: string
      readonly title?: string
      readonly excerpt?: string
    }

export interface KnowledgeEntity {
  readonly id: string
  readonly kind: KnowledgeEntityKind
  readonly name: string
  /** Other names the entity is found by (a nickname, an email, an old company name). */
  readonly aliases: readonly string[]
  /** Epoch milliseconds. */
  readonly createdAt: number
  readonly updatedAt: number
}

export interface KnowledgeFact {
  readonly id: string
  readonly entityId: string
  readonly statement: string
  /**
   * What kind of claim the statement is. The store writes it on every new record; a record written
   * before claim kinds existed has none and is a `fact` (read it with {@link claimKindOf}).
   */
  readonly claimKind?: KnowledgeClaimKind
  readonly source: KnowledgeSource
  /** Epoch milliseconds: when the fact was recorded. */
  readonly recordedAt: number
  /** The fact that replaced this one; absent while it is current. */
  readonly supersededBy?: string
  readonly supersededAt?: number
}

/** The kind of claim `fact` is: its `claimKind`, or `fact` for a record written before claim kinds existed. */
export function claimKindOf(fact: Pick<KnowledgeFact, 'claimKind'>): KnowledgeClaimKind {
  return fact.claimKind ?? 'fact'
}

/** `owed-by-owner`: the owner promised the entity something. `owed-to-owner`: the entity promised the owner. */
export const COMMITMENT_DIRECTIONS = ['owed-by-owner', 'owed-to-owner'] as const
export type CommitmentDirection = (typeof COMMITMENT_DIRECTIONS)[number]

export interface KnowledgeCommitment {
  readonly id: string
  readonly entityId: string
  readonly direction: CommitmentDirection
  readonly description: string
  /** A calendar date, `YYYY-MM-DD`, when one was agreed. */
  readonly dueDate?: string
  readonly status: 'open' | 'done'
  readonly source: KnowledgeSource
  readonly recordedAt: number
  readonly completedAt?: number
  readonly completionNote?: string
}

/** The base of every error the store raises about a request or its file. */
export class KnowledgeError extends LoopZeroAgentError {
  override readonly name: string = 'KnowledgeError'
}

/** The store file cannot be read as knowledge. Not retryable: the file is refused until somebody edits it. */
export class KnowledgeStoreError extends KnowledgeError {
  override readonly name = 'KnowledgeStoreError'
  readonly file: string

  constructor(file: string, detail: string, options: { cause?: unknown } = {}) {
    super(`${file}: ${detail}`, { code: 'KNOWLEDGE_STORE_INVALID', isRetryable: false, ...options })
    this.file = file
  }
}

/** A request the store refuses as given: an empty field, a bad date, a source without its origin. */
export class KnowledgeInputError extends KnowledgeError {
  override readonly name = 'KnowledgeInputError'

  constructor(detail: string) {
    super(detail, { code: 'KNOWLEDGE_INPUT_INVALID', isRetryable: false })
  }
}

/** An id that names no record. */
export class KnowledgeNotFoundError extends KnowledgeError {
  override readonly name = 'KnowledgeNotFoundError'

  constructor(kind: 'entity' | 'fact' | 'commitment', id: string) {
    super(`no ${kind} with id ${JSON.stringify(id)}`, {
      code: 'KNOWLEDGE_NOT_FOUND',
      isRetryable: false,
    })
  }
}

/** A name that several entities answer to, or a change the record's state forbids. */
export class KnowledgeConflictError extends KnowledgeError {
  override readonly name = 'KnowledgeConflictError'

  constructor(detail: string) {
    super(detail, { code: 'KNOWLEDGE_CONFLICT', isRetryable: false })
  }
}
