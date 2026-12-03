/**
 * The records of the knowledge store and the errors it raises. Five record types, all kept in one
 * file:
 *
 * - an entity is someone or something the owner talks about, found by its name or an alias, typed
 *   by the store's ontology (`knowledge-ontology.ts`). Two entities found to be one are merged: the
 *   absorbed one stays in the file, pointing at the survivor, and can be unmerged;
 * - a fact is one claim about one entity. A newer fact may replace an older one; the older one
 *   stays in the file, marked as replaced, so the history of what was believed is kept. A fact can
 *   be withdrawn: it stays in the file, marked, and leaves every answer;
 * - a commitment is a promise between the owner and one entity, in one direction (the owner owes
 *   it, or it is owed to the owner), open until it is marked done;
 * - a relationship is one typed, directed edge between two entities (`works_at`, `leads`), with the
 *   label the ontology declares;
 * - a pin is a short summary the owner approved for automatic recall, with the phrases that bring
 *   it into a turn.
 *
 * Every fact, commitment and relationship carries its {@link KnowledgeSource}: the conversation,
 * page or hand edit of the vault it came from, and when it was recorded.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** The entity types of the default ontology, `loopzero-knowledge-default`. */
export const KNOWLEDGE_ENTITY_KINDS = [
  'person',
  'organization',
  'project',
  'place',
  'concept',
  'meeting',
  'other',
] as const
/** The type of an entity: a name the store's ontology declares (the defaults are {@link KNOWLEDGE_ENTITY_KINDS}). */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- the public name consumers already import, kept now that any ontology type is allowed
export type KnowledgeEntityKind = string

/**
 * What a claim about an entity is: `fact` (a role, an employer, a place, a relationship),
 * `preference` (what someone likes or wants), `decision` (a choice that was made, such as a tool or
 * a vendor), `event` (something that happened) or `belief` (what someone thinks is true, held by
 * the person named in `heldBy`, who is not necessarily the entity the belief is about).
 */
export const KNOWLEDGE_CLAIM_KINDS = ['fact', 'preference', 'decision', 'event', 'belief'] as const
export type KnowledgeClaimKind = (typeof KNOWLEDGE_CLAIM_KINDS)[number]

/**
 * Who asserts a claim: `source` (a source states it: what someone said or a page wrote),
 * `user_belief` (the owner's own view or statement, including a hand edit of the vault) or
 * `agent_inference` (the assistant's own conclusion). An agent inference is never injected into a
 * turn by automatic recall and never approved for it.
 */
export const KNOWLEDGE_ASSERTION_ORIGINS = ['source', 'user_belief', 'agent_inference'] as const
export type KnowledgeAssertionOrigin = (typeof KNOWLEDGE_ASSERTION_ORIGINS)[number]

/**
 * Where a record came from. `excerpt` is the words it was taken from, as they were said or written,
 * so a person can check the record against its origin. `vault-edit` is a change the owner made by
 * hand to a page of the vault, read back into the store.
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
  | {
      readonly kind: 'vault-edit'
      /** The page, relative to the vault directory. */
      readonly path: string
      /** Epoch milliseconds: when the store read the edit. */
      readonly observedAt: number
      readonly excerpt?: string
    }
  | KnowledgeDocumentSource

/**
 * The sources a document scribe reads (`knowledge-document-scribes.ts`): a mail, a message of a
 * shared chat channel, a meeting-notes file. Each is written by someone other than the owner, so
 * automatic recall only points at a record from one and never injects its words.
 */
export const KNOWLEDGE_DOCUMENT_SOURCE_KINDS = ['mail', 'chat', 'meeting-notes'] as const
export type KnowledgeDocumentSourceKind = (typeof KNOWLEDGE_DOCUMENT_SOURCE_KINDS)[number]

export type KnowledgeDocumentSource =
  | {
      readonly kind: 'mail'
      /** The mail's Message-ID, without angle brackets. */
      readonly messageId: string
      /** The sender's address. */
      readonly from: string
      readonly subject?: string
      /** Epoch milliseconds: when the mail was received. */
      readonly receivedAt: number
      readonly excerpt?: string
    }
  | {
      readonly kind: 'chat'
      /** The chat platform, such as `slack`. */
      readonly platform: string
      readonly channelId: string
      /** The platform's id of the message the excerpt is in (a Slack `ts`). */
      readonly messageId: string
      /** The platform's id of the message's author. */
      readonly author: string
      /** Epoch milliseconds: when the message was posted. */
      readonly postedAt: number
      readonly excerpt?: string
    }
  | {
      readonly kind: 'meeting-notes'
      /** The notes file, relative to the folder the scribe watches. */
      readonly path: string
      readonly title?: string
      /** Epoch milliseconds: the file's modification time when it was read. */
      readonly modifiedAt: number
      readonly excerpt?: string
    }

/** Where a document came from: its source without the excerpt, which the extractor adds per record. */
export type KnowledgeDocumentOrigin = KnowledgeDocumentSource extends infer S
  ? S extends KnowledgeDocumentSource
    ? Omit<S, 'excerpt'>
    : never
  : never

/** The value of one ontology field of an entity. */
export type KnowledgeFieldValue = string | number | boolean | readonly string[]

export interface KnowledgeEntity {
  readonly id: string
  readonly kind: KnowledgeEntityKind
  readonly name: string
  /** Other names the entity is found by (a nickname, an email, an old company name). */
  readonly aliases: readonly string[]
  /** The values of the fields the ontology declares for the entity's type. */
  readonly fields?: Readonly<Record<string, KnowledgeFieldValue>>
  /** Epoch milliseconds. */
  readonly createdAt: number
  readonly updatedAt: number
  /** The entity this one was merged into; absent while it stands on its own. */
  readonly mergedInto?: string
  readonly mergedAt?: number
  readonly mergeReason?: string
  /** What the merge added to the survivor, so an unmerge can take it back. */
  readonly mergeAdded?: {
    readonly aliases: readonly string[]
    readonly fields: readonly string[]
  }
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
  /** Who asserts it; absent on a record written before origins existed, which is `source` ({@link assertionOriginOf}). */
  readonly assertionOrigin?: KnowledgeAssertionOrigin
  /** For a belief: who holds it, as named (`owner` for the owner's own view). */
  readonly heldBy?: string
  readonly source: KnowledgeSource
  /** Epoch milliseconds: when the fact was recorded. */
  readonly recordedAt: number
  /** The fact that replaced this one; absent while it is current. */
  readonly supersededBy?: string
  readonly supersededAt?: number
  /** When the fact was withdrawn, and why; absent while it stands. */
  readonly withdrawnAt?: number
  readonly withdrawReason?: string
}

/** One typed, directed edge between two entities. */
export interface KnowledgeRelationship {
  readonly id: string
  readonly fromId: string
  readonly toId: string
  /** A relationship type the ontology declares, such as `works_at`. */
  readonly label: string
  readonly source: KnowledgeSource
  readonly recordedAt: number
  readonly withdrawnAt?: number
  readonly withdrawReason?: string
}

/** A summary the owner approved for automatic recall. */
export interface KnowledgePin {
  readonly id: string
  /** The only text automatic recall injects for this pin. */
  readonly summary: string
  /** Phrases that bring the pin into a turn when a message contains one (ignoring case and accents). */
  readonly triggers: readonly string[]
  /** The entity the pin is about, when it is about one. */
  readonly entityId?: string
  readonly createdAt: number
}

/** The kind of claim `fact` is: its `claimKind`, or `fact` for a record written before claim kinds existed. */
export function claimKindOf(fact: Pick<KnowledgeFact, 'claimKind'>): KnowledgeClaimKind {
  return fact.claimKind ?? 'fact'
}

/** Who asserts `fact`: its `assertionOrigin`, or `source` for a record written before origins existed. */
export function assertionOriginOf(
  fact: Pick<KnowledgeFact, 'assertionOrigin'>,
): KnowledgeAssertionOrigin {
  return fact.assertionOrigin ?? 'source'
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

  constructor(
    kind: 'entity' | 'fact' | 'commitment' | 'relationship' | 'pin' | 'record',
    id: string,
  ) {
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

/**
 * The store's ontology file cannot be used: it is not YAML, has another format, or declares a type
 * badly (a missing directory, a field of an unknown type, a relationship naming an undeclared
 * type). Not retryable: the store refuses to open until somebody edits the file.
 */
export class KnowledgeOntologyError extends KnowledgeError {
  override readonly name = 'KnowledgeOntologyError'
  readonly file: string

  constructor(file: string, detail: string, options: { cause?: unknown } = {}) {
    super(`${file}: ${detail}`, {
      code: 'KNOWLEDGE_ONTOLOGY_INVALID',
      isRetryable: false,
      ...options,
    })
    this.file = file
  }
}

/** One item of a vault page that could not be read back into the store, and why. */
export interface KnowledgeVaultConflictItem {
  /** The record id, or `page` for the page as a whole, or `new` for a new line. */
  readonly id: string
  readonly reason: string
  /** The item as the store holds it now, when it has one, so the owner can align the page. */
  readonly stored?: string
}

/**
 * A hand edit of a vault page conflicts with the store: an item changed both on the page and in the
 * store since the page was written, or the page holds something the store cannot read. Nothing of
 * the page is applied, the page is left as the owner wrote it (never overwritten while the conflict
 * stands) and a copy is kept under `vault/.conflicts/`. Editing the page so every item is either as
 * the store wrote it or changed only on the page resolves it.
 */
export class KnowledgeVaultConflictError extends KnowledgeError {
  override readonly name = 'KnowledgeVaultConflictError'
  readonly path: string
  readonly items: readonly KnowledgeVaultConflictItem[]
  /** The copy of the page, relative to the vault directory. */
  readonly copy: string

  constructor(path: string, items: readonly KnowledgeVaultConflictItem[], copy: string) {
    const listed = items.map((item) => `${item.id}: ${item.reason}`).join('; ')
    super(
      `vault page ${path} conflicts with the store, nothing of it was applied (copy at ${copy}): ${listed}`,
      {
        code: 'KNOWLEDGE_VAULT_CONFLICT',
        isRetryable: false,
      },
    )
    this.path = path
    this.items = items
    this.copy = copy
  }
}
