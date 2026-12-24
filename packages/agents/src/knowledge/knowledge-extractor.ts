/**
 * The knowledge extractor: read a finished conversation turn (or a longer transcript) and keep the
 * facts and commitments it states, without the agent being asked to.
 *
 * One JSON-only model call proposes records. Before it, the extractor finds the stored entities the
 * transcript names (by name or alias) and shows the model their current facts and open
 * commitments, each with its id, so the model can say that a statement repeats one (`duplicate_of`)
 * or replaces one (`replaces`). What the model proposes is then checked by code, not trusted:
 *
 * - every record must carry an excerpt that occurs word for word in what the owner said (the user
 *   messages), or it is skipped as unsupported; the excerpt becomes the record's provenance, with
 *   the conversation id. A batch of documents (mails, chat channel messages, meeting notes, read
 *   by a document scribe) is evidence as a whole instead: the excerpt must occur in one document,
 *   and the record's source is that document's (`mail`, `chat` or `meeting-notes`), never the
 *   owner's own word;
 * - a fact equal to a current fact of the same entity, or a commitment equal to an open one, is
 *   skipped as a duplicate whatever the model said, so running the extractor twice on the same
 *   turn adds nothing;
 * - a replacement must name a current fact of the same entity; the old fact stays in the store,
 *   marked as replaced, so the timeline keeps what was believed before.
 *
 * - `entity_kind` is an enum of the entity types the store's ontology declares when the extraction
 *   runs, so a type added in `vault/ontology.yaml` can be proposed, and one it does not declare
 *   cannot.
 *
 * The conversation and the known records reach the model as untrusted data: each message in a
 * `<conversation_message>` tag (each document in a `<document>` tag) and the records in
 * `<known_records>`, a forged closing tag escaped, so text inside them cannot pass itself off as the
 * prompt. From documents the extractor only adds records: a document's claim never replaces a
 * stored fact (it stands beside it), and nothing a document says can withdraw or change a record.
 * A document that addresses the model is quarantined, and a record taken from a line telling the
 * reader to change the knowledge is refused (`knowledge-document-guard.ts`), whatever the model
 * proposed.
 *
 * Extractions run one after another, so the duplicate check of one sees what the previous stored.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { z } from 'zod'

import { normalizeForMatch } from '../research/research-report.js'

import { extractionPrompt, knownEntities } from './knowledge-extraction-prompt.js'
import {
  conversationReading,
  documentReading,
  type ExtractionMessage,
  type KnowledgeDocument,
  type Reading,
} from './knowledge-reading.js'
import type { KnowledgeStore } from './knowledge-store.js'
import {
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_CLAIM_KINDS,
  KnowledgeInputError,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
  type KnowledgeSource,
} from './knowledge-types.js'

export type { ExtractionMessage, KnowledgeDocument } from './knowledge-reading.js'

/**
 * Produces one object that satisfies `schema` for `prompt`, with no tools (the same port deep
 * research takes). `signal` aborts when the extraction is cancelled.
 */
export type KnowledgeGenerate = (
  prompt: string,
  schema: z.ZodType,
  signal?: AbortSignal,
) => Promise<unknown>

export interface KnowledgeExtractionInput {
  /** The conversation (session, thread) the records are attributed to. */
  readonly conversationId: string
  /** The turn or transcript, oldest first. */
  readonly messages: readonly ExtractionMessage[]
  readonly signal?: AbortSignal
}

/**
 * Documents written by someone other than the owner (mails, messages of a shared chat channel,
 * meeting notes), read in place of a conversation. Every document counts as evidence, and each
 * record is attributed to the document its excerpt occurs in, as a source of that document's kind.
 */
export interface KnowledgeDocumentExtractionInput {
  /** The id the result and the scribe's reports name this batch by, such as `mail:<message id>`. */
  readonly conversationId: string
  /** Oldest first. */
  readonly documents: readonly KnowledgeDocument[]
  readonly signal?: AbortSignal
}

/** Whether `input` carries documents rather than a conversation. */
export function isDocumentExtraction(
  input: KnowledgeExtractionInput | KnowledgeDocumentExtractionInput,
): input is KnowledgeDocumentExtractionInput {
  return 'documents' in input
}

/** Why a proposal was not stored. */
export type ExtractionSkipReason =
  | 'unsupported'
  | 'duplicate'
  | 'unknown_replacement'
  | 'ambiguous_entity'
  | 'invalid'
  /**
   * From a document: it addresses the model, or the excerpt's line tells the reader to change the
   * knowledge. From a conversation: the excerpt, or a value the record states, comes only from an
   * owner message that addresses the model.
   */
  | 'instruction'

export interface ExtractionSkip {
  readonly kind: 'fact' | 'commitment'
  readonly entity: string
  readonly text: string
  readonly reason: ExtractionSkipReason
  readonly detail?: string
}

export interface KnowledgeExtractionResult {
  readonly conversationId: string
  readonly facts: readonly KnowledgeFact[]
  readonly commitments: readonly KnowledgeCommitment[]
  /** The facts a new fact replaced, with the id of the fact that replaced each. */
  readonly superseded: readonly { readonly factId: string; readonly by: string }[]
  readonly skipped: readonly ExtractionSkip[]
}

export interface CreateKnowledgeExtractorOptions {
  readonly store: KnowledgeStore
  readonly generate: KnowledgeGenerate
  /** Records one extraction keeps at most. Default 12. */
  readonly maxRecords?: number
  /** Characters of the transcript the model reads, the latest kept. Default 24 000. */
  readonly maxTranscriptChars?: number
  /** Stored entities shown to the model at most. Default 20. */
  readonly maxKnownEntities?: number
  /** The clock the prompt dates relative days by. Default `Date.now`. */
  readonly now?: () => number
}

export interface KnowledgeExtractor {
  /**
   * Propose, check and store the records of one turn, transcript or batch of documents. Rejects with
   * {@link KnowledgeExtractionError} when the model call fails or answers with something that is
   * not a proposal list (nothing is stored then), and with the store's own error when a write fails.
   */
  extract(
    input: KnowledgeExtractionInput | KnowledgeDocumentExtractionInput,
  ): Promise<KnowledgeExtractionResult>
}

/** The model call failed or its answer was not a proposal list. Retryable: nothing was stored. */
export class KnowledgeExtractionError extends LoopZeroAgentError {
  override readonly name = 'KnowledgeExtractionError'
  readonly conversationId: string

  constructor(conversationId: string, detail: string, options: { cause?: unknown } = {}) {
    super(`knowledge extraction of ${conversationId}: ${detail}`, {
      code: 'KNOWLEDGE_EXTRACTION_FAILED',
      isRetryable: true,
      ...options,
    })
    this.conversationId = conversationId
  }
}

const DEFAULT_MAX_RECORDS = 12
const DEFAULT_MAX_TRANSCRIPT_CHARS = 24_000
const DEFAULT_MAX_KNOWN_ENTITIES = 20

const CLAIM_KIND_FIELD = z
  .enum(KNOWLEDGE_CLAIM_KINDS)
  .describe(
    'fact: a role, employer, place or relationship; preference: what someone likes or wants; decision: a choice that was made; event: something that happened; belief: what someone thinks is true, which may be wrong (give held_by).',
  )

const HELD_BY_FIELD = z
  .string()
  .describe(
    'For a belief: who holds it, by name, or owner for the owner; an empty string for any other claim.',
  )

/**
 * The answer schemas for one extraction, whose `entity_kind` is an enum of the entity types the
 * store's ontology declares when the extraction runs (the default ontology's, or those of
 * `vault/ontology.yaml`), so a model can propose a type the owner added.
 */
function proposalSchemas(entityKinds: readonly [string, ...string[]]) {
  const entityKind = z.enum(entityKinds)
  const factFields = {
    entity: z.string().describe('The name of the person, organization, project or place.'),
    entity_kind: entityKind,
    statement: z.string().describe('One durable claim about the entity, as a full sentence.'),
    excerpt: z.string().describe('The exact words the claim was taken from.'),
    duplicate_of: z
      .string()
      .describe('The id of a known fact this one repeats; an empty string when none.'),
    replaces: z
      .string()
      .describe(
        'The id of a known fact this one contradicts or updates; an empty string when none.',
      ),
  }
  const commitments = z
    .array(
      z.object({
        entity: z.string(),
        entity_kind: entityKind,
        direction: z.enum(COMMITMENT_DIRECTIONS),
        description: z.string().describe('What was promised, as one sentence.'),
        due_date: z
          .string()
          .describe('YYYY-MM-DD when a date was agreed; an empty string when none.'),
        excerpt: z.string().describe('The exact words the promise was taken from.'),
        duplicate_of: z
          .string()
          .describe(
            'The id of a known open commitment this one repeats; an empty string when none.',
          ),
      }),
    )
    .describe('Promises between the owner and someone; empty when there are none.')
  return {
    /** What the model is asked for: every field required, so a strict structured output accepts it. */
    proposal: z.object({
      facts: z
        .array(z.object({ ...factFields, claim_kind: CLAIM_KIND_FIELD, held_by: HELD_BY_FIELD }))
        .describe('Claims worth remembering; empty when there are none.'),
      commitments,
    }),
    /** What is accepted back: an answer that gives no `claim_kind` (an older model call) gives a fact. */
    answer: z.object({
      facts: z.array(
        z.object({
          ...factFields,
          claim_kind: CLAIM_KIND_FIELD.optional(),
          held_by: HELD_BY_FIELD.optional(),
        }),
      ),
      commitments,
    }),
  }
}

type Proposal = z.infer<ReturnType<typeof proposalSchemas>['answer']>
type FactProposal = Proposal['facts'][number]
type CommitmentProposal = Proposal['commitments'][number]

/**
 * Who holds a proposed belief: the owner's own view is a `user_belief`, anyone else's is what a
 * source said. A held_by on a claim that is not a belief is dropped, and a belief without one is
 * refused by the store and skipped.
 */
function beliefOf(
  proposal: FactProposal,
  fromDocument: boolean,
): { heldBy?: string; assertionOrigin?: 'user_belief' } {
  const heldBy = proposal.held_by?.trim() ?? ''
  if (proposal.claim_kind !== 'belief' || heldBy === '') return {}
  if (heldBy.toLowerCase() !== 'owner') return { heldBy }
  // A document's author saying what the owner thinks is that author's claim, not the owner's own view.
  return fromDocument ? { heldBy: 'owner' } : { heldBy: 'owner', assertionOrigin: 'user_belief' }
}

/** The current fact this proposal repeats: the same statement, or the one the model says it repeats. */
function repeatedFact(
  proposal: FactProposal,
  statement: string,
  current: readonly KnowledgeFact[],
): KnowledgeFact | undefined {
  const duplicateOf = proposal.duplicate_of.trim()
  return (
    current.find((fact) => normalizeForMatch(fact.statement) === normalizeForMatch(statement)) ??
    current.find((fact) => fact.id === duplicateOf)
  )
}

/** Build an extractor over `options.store`. */
export function createKnowledgeExtractor(
  options: CreateKnowledgeExtractorOptions,
): KnowledgeExtractor {
  const { store, generate } = options
  const maxRecords = positive('maxRecords', options.maxRecords ?? DEFAULT_MAX_RECORDS)
  const maxChars = positive(
    'maxTranscriptChars',
    options.maxTranscriptChars ?? DEFAULT_MAX_TRANSCRIPT_CHARS,
  )
  const maxEntities = positive(
    'maxKnownEntities',
    options.maxKnownEntities ?? DEFAULT_MAX_KNOWN_ENTITIES,
  )
  const now = options.now ?? Date.now
  let chain: Promise<unknown> = Promise.resolve()

  const extractOne = async (
    input: KnowledgeExtractionInput | KnowledgeDocumentExtractionInput,
  ): Promise<KnowledgeExtractionResult> => {
    const conversationId = input.conversationId.trim()
    const empty = { conversationId, facts: [], commitments: [], superseded: [], skipped: [] }
    const reading = isDocumentExtraction(input)
      ? documentReading(input.documents, maxChars)
      : conversationReading(conversationId, input.messages, maxChars)
    if (reading === undefined) return empty
    const ontology = store.ontology()
    const kinds = [...ontology.entityTypes.keys()]
    if (kinds.length === 0) {
      throw new KnowledgeExtractionError(conversationId, 'the ontology declares no entity type')
    }
    const schemas = proposalSchemas(kinds as [string, ...string[]])
    const known = knownEntities(store, reading.text, maxEntities)
    const prompt = extractionPrompt(reading, known, ontology, maxRecords, now())
    let raw: unknown
    try {
      raw = await generate(prompt, schemas.proposal, input.signal)
    } catch (error) {
      input.signal?.throwIfAborted()
      throw new KnowledgeExtractionError(
        conversationId,
        `the model call failed: ${messageOf(error)}`,
        {
          cause: error,
        },
      )
    }
    const parsed = schemas.answer.safeParse(raw)
    if (!parsed.success) {
      throw new KnowledgeExtractionError(
        conversationId,
        `the model's answer is not a proposal list: ${parsed.error.message}`,
      )
    }
    input.signal?.throwIfAborted()
    const run = new ExtractionRun(store, conversationId, reading, maxRecords)
    for (const fact of parsed.data.facts) await run.fact(fact)
    for (const commitment of parsed.data.commitments) await run.commitment(commitment)
    return run.result()
  }

  return {
    extract: (input) => {
      if (input.conversationId.trim().length === 0) {
        return Promise.reject(
          new KnowledgeExtractionError(
            '(none)',
            'conversationId is empty; a record needs its origin',
          ),
        )
      }
      const done = chain.then(() => extractOne(input))
      chain = done.catch(() => undefined)
      return done
    },
  }
}

class ExtractionRun {
  private readonly facts: KnowledgeFact[] = []
  private readonly commitments: KnowledgeCommitment[] = []
  private readonly superseded: { factId: string; by: string }[] = []
  private readonly skipped: ExtractionSkip[] = []

  constructor(
    private readonly store: KnowledgeStore,
    private readonly conversationId: string,
    private readonly reading: Reading,
    private readonly maxRecords: number,
  ) {}

  result(): KnowledgeExtractionResult {
    return {
      conversationId: this.conversationId,
      facts: this.facts,
      commitments: this.commitments,
      superseded: this.superseded,
      skipped: this.skipped,
    }
  }

  private full(): boolean {
    return this.facts.length + this.commitments.length >= this.maxRecords
  }

  private skip(
    kind: 'fact' | 'commitment',
    entity: string,
    text: string,
    reason: ExtractionSkipReason,
    detail?: string,
  ): void {
    this.skipped.push({ kind, entity, text, reason, ...(detail === undefined ? {} : { detail }) })
  }

  async fact(proposal: FactProposal): Promise<void> {
    const statement = proposal.statement.trim()
    const name = proposal.entity.trim()
    if (statement.length === 0 || name.length === 0) {
      this.skip('fact', name, statement, 'invalid', 'empty entity or statement')
      return
    }
    if (this.full()) {
      this.skip(
        'fact',
        name,
        statement,
        'invalid',
        'the record limit of one extraction was reached',
      )
      return
    }
    const attributed = this.reading.attribute(proposal.excerpt, statement)
    if ('refused' in attributed) {
      this.skip('fact', name, statement, attributed.refused, attributed.detail)
      return
    }
    const { source } = attributed
    const named = this.entitiesNamed(name, proposal.entity_kind)
    if (named.length > 1) {
      this.skip('fact', name, statement, 'ambiguous_entity')
      return
    }
    const entity = named.at(0)
    const current = entity === undefined ? [] : this.store.profile(entity.id).facts
    const repeated = repeatedFact(proposal, statement, current)
    if (repeated !== undefined) {
      this.skip('fact', name, statement, 'duplicate', `repeats ${repeated.id}`)
      return
    }
    // A document never replaces a fact: its claim stands beside the old one, so a mail cannot
    // push a record the owner stated out of the current facts (and out of recall).
    const replaces = this.reading.mode === 'documents' ? '' : proposal.replaces.trim()
    const replaced = replaces === '' ? undefined : current.find((fact) => fact.id === replaces)
    if (replaces !== '' && replaced === undefined) {
      this.skip(
        'fact',
        name,
        statement,
        'unknown_replacement',
        `${replaces} is not a current fact about ${name}`,
      )
      return
    }
    await this.storeFact(proposal, { name, statement, source, entity, replaced })
  }

  private async storeFact(
    proposal: FactProposal,
    checked: {
      name: string
      statement: string
      source: KnowledgeSource
      entity: KnowledgeEntity | undefined
      replaced: KnowledgeFact | undefined
    },
  ): Promise<void> {
    const { name, statement, source, entity, replaced } = checked
    try {
      const recorded = await this.store.recordFact({
        entity: entity === undefined ? { name, kind: proposal.entity_kind } : { id: entity.id },
        statement,
        claimKind: proposal.claim_kind ?? 'fact',
        ...beliefOf(proposal, this.reading.mode === 'documents'),
        source,
        ...(replaced === undefined ? {} : { supersedes: replaced.id }),
      })
      this.facts.push(recorded.fact)
      if (replaced !== undefined)
        this.superseded.push({ factId: replaced.id, by: recorded.fact.id })
    } catch (error) {
      // A field the store refuses (too long) is the model's mistake about one record, not a failed extraction.
      if (!(error instanceof KnowledgeInputError)) throw error
      this.skip('fact', name, statement, 'invalid', error.message)
    }
  }

  async commitment(proposal: CommitmentProposal): Promise<void> {
    const description = proposal.description.trim()
    const name = proposal.entity.trim()
    if (description.length === 0 || name.length === 0) {
      this.skip('commitment', name, description, 'invalid', 'empty entity or description')
      return
    }
    if (this.full()) {
      this.skip(
        'commitment',
        name,
        description,
        'invalid',
        'the record limit of one extraction was reached',
      )
      return
    }
    const attributed = this.reading.attribute(proposal.excerpt, description)
    if ('refused' in attributed) {
      this.skip('commitment', name, description, attributed.refused, attributed.detail)
      return
    }
    const { source } = attributed
    const named = this.entitiesNamed(name, proposal.entity_kind)
    if (named.length > 1) {
      this.skip('commitment', name, description, 'ambiguous_entity')
      return
    }
    const entity = named.at(0)
    const open =
      entity === undefined
        ? []
        : this.store.openCommitments({ entityId: entity.id, direction: proposal.direction })
    const duplicateOf = proposal.duplicate_of.trim()
    const same = open.find(
      (c) =>
        c.id === duplicateOf || normalizeForMatch(c.description) === normalizeForMatch(description),
    )
    if (same !== undefined) {
      this.skip('commitment', name, description, 'duplicate', `repeats ${same.id}`)
      return
    }
    const due = proposal.due_date.trim()
    try {
      const recorded = await this.store.recordCommitment({
        entity: entity === undefined ? { name, kind: proposal.entity_kind } : { id: entity.id },
        direction: proposal.direction,
        description,
        ...(due === '' ? {} : { dueDate: due }),
        source,
      })
      this.commitments.push(recorded.commitment)
    } catch (error) {
      // A malformed due date is the model's mistake about one record, not a failed extraction.
      if (!(error instanceof KnowledgeInputError)) throw error
      this.skip('commitment', name, description, 'invalid', error.message)
    }
  }

  /**
   * The stored entities `name` names exactly (name or alias): those of `kind` when there are any,
   * else those of any kind. None: a new entity; more than one: ambiguous.
   */
  private entitiesNamed(name: string, kind: KnowledgeEntity['kind']): KnowledgeEntity[] {
    const wanted = normalizeForMatch(name)
    const exact = (candidates: readonly KnowledgeEntity[]): KnowledgeEntity[] =>
      candidates.filter((e) => [e.name, ...e.aliases].some((n) => normalizeForMatch(n) === wanted))
    const ofKind = exact(this.store.findEntities(name, kind))
    return ofKind.length > 0 ? ofKind : exact(this.store.findEntities(name))
  }
}

function positive(field: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new LoopZeroAgentError(
      `knowledge extractor: ${field} must be a positive integer, got ${String(value)}`,
      {
        code: 'KNOWLEDGE_EXTRACTION_CONFIG',
        isRetryable: false,
      },
    )
  }
  return value
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
