/* eslint-disable max-lines -- one tool definition after another */
/**
 * The agent-facing side of the knowledge store: the `knowledge_*` tools through which the agent
 * records what it learns about people, commitments and how they connect, reads it back with where
 * it came from, searches it, corrects it (withdraw, merge, unmerge) and reads its history. Every
 * tool reads the hand edits of the vault into the store first, so it answers from what the owner
 * wrote there too.
 *
 * Provenance is not left to the model: a record made in a conversation carries that conversation's
 * id, which the tool reads from the run (`ctx.threadId`), and the model adds only the words it took
 * the record from (`excerpt`) or the page it read it on (`source_url`).
 */
import { Tool, type CustomTool } from 'loopzero-sdk'
import { z } from 'zod'

import { KNOWLEDGE_RECORD_KINDS, type KnowledgeIndex } from './knowledge-index.js'
import {
  fuseHits,
  KnowledgeEmbeddingError,
  type KnowledgeSemanticHit,
  type KnowledgeSemanticIndex,
  type KnowledgeSemanticSearchOptions,
} from './knowledge-semantic-index.js'
import type { EntityRef, KnowledgeStore, KnowledgeTimelineEntry } from './knowledge-store.js'
import {
  assertionOriginOf,
  claimKindOf,
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_ASSERTION_ORIGINS,
  KNOWLEDGE_CLAIM_KINDS,
  KnowledgeError,
  KnowledgeInputError,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
  type KnowledgePin,
  type KnowledgeSource,
} from './knowledge-types.js'

/** The run context a tool handler receives from the SDK. */
export interface KnowledgeToolContext {
  readonly threadId?: string
}

export interface CreateKnowledgeToolsOptions {
  readonly store: KnowledgeStore
  /**
   * The conversation a record made in this run is attributed to. Default: the run's `threadId`.
   * When it yields nothing and the model gives no `source_url`, the record is refused rather than
   * stored without an origin.
   */
  readonly conversationId?: (ctx: KnowledgeToolContext | undefined) => string | undefined
  /** Entities one lookup returns at most. Default 5. */
  readonly maxLookupResults?: number
  /** The search index; without it there is no `knowledge_search` tool. */
  readonly index?: KnowledgeIndex
  /** Adds search by meaning to `knowledge_search`, beside the words. Needs `index`. */
  readonly semantic?: KnowledgeSemanticIndex
  /**
   * Whether the person in this run may approve summaries for automatic recall
   * (`knowledge_recall_pin`). Default: nobody may; give it only to the owner's own conversation.
   */
  readonly canApprove?: (ctx: KnowledgeToolContext | undefined) => boolean
}

/** Every knowledge tool; `knowledge_search` is built only with an index. */
export const KNOWLEDGE_TOOL_NAMES = [
  'knowledge_record_fact',
  'knowledge_record_commitment',
  'knowledge_lookup',
  'knowledge_open_commitments',
  'knowledge_complete_commitment',
  'knowledge_timeline',
  'knowledge_search',
  'knowledge_connections',
  'knowledge_record_relationship',
  'knowledge_withdraw',
  'knowledge_merge',
  'knowledge_unmerge',
  'knowledge_ontology',
  'knowledge_recall_pin',
  'knowledge_history',
] as const

const DEFAULT_MAX_LOOKUP_RESULTS = 5

const entityShape = {
  entity: z.string().min(1).describe('The name of the person, organization, project or place.'),
  kind: z
    .string()
    .min(1)
    .optional()
    .describe(
      'What the entity is (person, organization, project, place, concept, meeting, other, or a type knowledge_ontology lists); give it the first time.',
    ),
  aliases: z
    .array(z.string().min(1))
    .optional()
    .describe('Other names the entity goes by (nickname, email, former name).'),
}

const sourceShape = {
  excerpt: z
    .string()
    .min(1)
    .optional()
    .describe('The exact words, from the conversation or the page, the record was taken from.'),
  source_url: z
    .url()
    .optional()
    .describe('The page the record was read on; omit when it comes from this conversation.'),
  source_title: z.string().min(1).optional().describe('The title of that page.'),
}

interface EntityFields {
  readonly entity: string
  readonly kind?: string
  readonly aliases?: string[]
}
const SourceInput = z.object(sourceShape)

const RecordFactInput = z.object({
  ...entityShape,
  statement: z.string().min(1).describe('One fact about the entity, as a full sentence.'),
  claim_kind: z
    .enum(KNOWLEDGE_CLAIM_KINDS)
    .optional()
    .describe(
      'fact (default): a role, employer, place or relationship; preference: what someone likes or wants; decision: a choice that was made; event: something that happened; belief: what someone thinks is true (give held_by).',
    ),
  held_by: z
    .string()
    .min(1)
    .optional()
    .describe("For a belief only: who holds it, by name, or owner for the owner's own view."),
  assertion_origin: z
    .enum(KNOWLEDGE_ASSERTION_ORIGINS)
    .optional()
    .describe(
      'source (default): someone said or wrote it; user_belief: the owner stated it as their own view; agent_inference: your own conclusion, never recalled automatically.',
    ),
  replaces_fact_id: z
    .string()
    .min(1)
    .optional()
    .describe('The id of a current fact this one corrects or updates, from knowledge_lookup.'),
  ...sourceShape,
})

const RecordCommitmentInput = z.object({
  ...entityShape,
  direction: z
    .enum(COMMITMENT_DIRECTIONS)
    .describe(
      'owed-by-owner: the owner promised it to the entity. owed-to-owner: the entity promised it to the owner.',
    ),
  description: z.string().min(1).describe('What was promised, as one sentence.'),
  due_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('The agreed date, YYYY-MM-DD, when there is one.'),
  ...sourceShape,
})

const LookupInput = z.object({
  query: z.string().min(1).describe('A name, alias or part of one.'),
  kind: z.string().min(1).optional(),
})

const OpenCommitmentsInput = z.object({
  entity: z
    .string()
    .min(1)
    .optional()
    .describe('Only the commitments with this entity (name or id).'),
  direction: z.enum(COMMITMENT_DIRECTIONS).optional(),
})

const CompleteInput = z.object({
  id: z.string().min(1).describe('The commitment id, from knowledge_open_commitments.'),
  note: z.string().min(1).optional().describe('How it was fulfilled, in one sentence.'),
})

const TimelineInput = z.object({
  entity: z.string().min(1).describe('The entity: a name, an alias or its id.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('The latest entries to return, at most 200. Default 50.'),
  since: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Only entries at or after this time (ISO 8601).'),
  until: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Only entries before this time (ISO 8601).'),
  claim_kind: z
    .enum(KNOWLEDGE_CLAIM_KINDS)
    .optional()
    .describe('Only entries about claims of this kind.'),
})

const SearchInput = z.object({
  query: z.string().min(1).describe('Words to find, in any language the records use.'),
  record_kinds: z.array(z.enum(KNOWLEDGE_RECORD_KINDS)).min(1).optional(),
  claim_kinds: z.array(z.enum(KNOWLEDGE_CLAIM_KINDS)).min(1).optional(),
  include_replaced: z
    .boolean()
    .optional()
    .describe(
      'Also return claims that were later replaced, as they were. Default false: a replaced claim answers with its replacement.',
    ),
  limit: z.number().int().min(1).max(50).optional(),
  offset: z.number().int().min(0).max(500).optional(),
})

const ConnectionsInput = z.object({
  entity: z.string().min(1).describe('The entity: a name, an alias or its id.'),
})

const RecordRelationshipInput = z.object({
  from: z.string().min(1).describe('The entity the connection starts at: a name or an id.'),
  from_kind: z.string().min(1).optional(),
  to: z.string().min(1).describe('The entity it ends at: a name or an id.'),
  to_kind: z.string().min(1).optional(),
  label: z
    .string()
    .min(1)
    .describe(
      'A relationship type knowledge_ontology lists, such as works_at, leads, member_of, reports_to.',
    ),
  ...sourceShape,
})

const WithdrawInput = z.object({
  id: z.string().min(1).describe('The id of a current fact or connection.'),
  reason: z.string().min(1).describe('Why it no longer stands, in one sentence.'),
})

const MergeInput = z.object({
  survivor: z.string().min(1).describe('The entity that stays: a name or an id.'),
  absorbed: z
    .string()
    .min(1)
    .describe('The entity that is the same one and goes into it: a name or an id.'),
  reason: z.string().min(1).describe('Why they are one, in one sentence.'),
})

const UnmergeInput = z.object({
  id: z.string().min(1).describe('The id of the entity that was merged into another.'),
  reason: z.string().min(1),
})

const PinInput = z.object({
  action: z.enum(['pin', 'unpin', 'list']),
  summary: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe('For pin: the exact words to bring into a turn, as the owner approved them.'),
  triggers: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(20)
    .optional()
    .describe('For pin: phrases that bring the summary into a turn when a message contains one.'),
  entity: z.string().min(1).optional().describe('For pin: the entity it is about, when one.'),
  id: z.string().min(1).optional().describe('For unpin: the pin id.'),
})

const HistoryInput = z.object({
  id: z
    .string()
    .min(1)
    .describe('The id of any record: entity, fact, commitment, connection or pin.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Checkpoints to read, newest first. Default 50.'),
})

const DEFAULT_TIMELINE_LIMIT = 50

type Answer = Record<string, unknown>
type Attribute = (
  input: z.infer<typeof SourceInput>,
  ctx: KnowledgeToolContext | undefined,
) => { source: KnowledgeSource } | { refusal: Answer }

/**
 * Build the six knowledge tools over `options.store`. A request the store refuses (an ambiguous
 * name, an unknown id, a record without an origin) is answered as `{ ok: false, error, message }`
 * for the model to read, and stores nothing; a failure to write the file is thrown, so the run
 * reports a tool error instead of a success that was never saved.
 */
export function createKnowledgeTools(options: CreateKnowledgeToolsOptions): CustomTool[] {
  if (options.semantic !== undefined && options.index === undefined) {
    throw new KnowledgeInputError('semantic adds to the search by words: give index too')
  }
  const { store } = options
  const conversationOf = options.conversationId ?? ((ctx) => ctx?.threadId)
  const attribute: Attribute = (input, ctx) => {
    const excerpt = input.excerpt === undefined ? {} : { excerpt: input.excerpt }
    if (input.source_url !== undefined) {
      const title = input.source_title === undefined ? {} : { title: input.source_title }
      return { source: { kind: 'url', url: input.source_url, ...title, ...excerpt } }
    }
    const conversationId = conversationOf(ctx)
    if (conversationId === undefined || conversationId.length === 0) {
      return {
        refusal: refusal(
          'no_provenance',
          'this run has no conversation id to attribute the record to; give source_url',
        ),
      }
    }
    return { source: { kind: 'conversation', conversationId, ...excerpt } }
  }
  return [
    recordFactTool(store, attribute),
    recordCommitmentTool(store, attribute),
    lookupTool(store, options.maxLookupResults ?? DEFAULT_MAX_LOOKUP_RESULTS),
    openCommitmentsTool(store),
    completeCommitmentTool(store),
    timelineTool(store),
    ...(options.index === undefined ? [] : [searchTool(store, options.index, options.semantic)]),
    connectionsTool(store),
    recordRelationshipTool(store, attribute),
    withdrawTool(store),
    mergeTool(store),
    unmergeTool(store),
    ontologyTool(store),
    pinTool(store, options.canApprove ?? (() => false)),
    historyTool(store),
  ]
}

/** What a search by meaning adds to one by words: its hits, or why there are none. */
async function byMeaning(
  semantic: KnowledgeSemanticIndex | undefined,
  query: string,
  options: KnowledgeSemanticSearchOptions,
): Promise<{ hits: readonly KnowledgeSemanticHit[]; failure?: string }> {
  if (semantic === undefined) return { hits: [] }
  try {
    return { hits: await semantic.search(query, options) }
  } catch (error) {
    // The words still answer when the embedding model is down, and the model is told what is missing.
    if (error instanceof KnowledgeEmbeddingError) return { hits: [], failure: error.message }
    throw error
  }
}

/** The most hits either search gives. */
const SEARCH_WINDOW = 50

function searchTool(
  store: KnowledgeStore,
  index: KnowledgeIndex,
  semantic: KnowledgeSemanticIndex | undefined,
): CustomTool {
  return Tool.create({
    name: 'knowledge_search',
    description:
      (semantic === undefined
        ? 'Search every remembered record (entities, claims, commitments, connections) by words, best match first. Every word is tried first, then any word. '
        : 'Search every remembered record (entities, claims, commitments, connections) by words and by meaning, best match first. semanticError says why there was no search by meaning. ') +
      'A hit has the part of the record around the words found; knowledge_lookup gives it whole. ' +
      'A claim later replaced answers with the claim that replaced it (via names the old one). ' +
      'Returns JSON: { ok: true, queryMode, hits: [{ recordKind, id, entityId, title, snippet, state, via }] } or { ok: false, error, message }.',
    inputSchema: SearchInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = SearchInput.parse(raw)
        const filters: KnowledgeSemanticSearchOptions = {
          ...(input.record_kinds === undefined ? {} : { recordKinds: input.record_kinds }),
          ...(input.claim_kinds === undefined ? {} : { claimKinds: input.claim_kinds }),
          lifecycle: input.include_replaced === true ? 'all' : 'current',
        }
        const page = {
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        }
        const near = await byMeaning(semantic, input.query, { ...filters, limit: SEARCH_WINDOW })
        // The two lists are merged before the page is cut, so a page is one of the merged list.
        const merged = near.hits.length > 0
        const result = index.search(input.query, {
          ...filters,
          ...(merged ? { limit: SEARCH_WINDOW } : page),
        })
        const { offset = 0, limit = 20 } = page
        const hits: readonly KnowledgeSemanticHit[] = merged
          ? fuseHits<KnowledgeSemanticHit>(result.hits, near.hits).slice(offset, offset + limit)
          : result.hits
        return {
          ok: true,
          queryMode: result.queryMode,
          ...(near.failure === undefined ? {} : { semanticError: near.failure }),
          hits: hits.map((hit) => ({
            recordKind: hit.recordKind,
            id: hit.id,
            entityId: hit.entityId,
            title: hit.title,
            snippet: hit.snippet,
            state: hit.state,
            ...(hit.via === undefined ? {} : { via: hit.via }),
          })),
        }
      }),
  })
}

function connectionsTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_connections',
    description:
      'List how an entity connects to others (works_at, leads, member_of and the other labels of the ontology), each with its source. ' +
      'Returns JSON: { ok: true, entity, connections: [{ id, label, direction, other, source, recordedAt }] } or { ok: false, error, message }.',
    inputSchema: ConnectionsInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, () => {
        const input = ConnectionsInput.parse(raw)
        const named = entityNamed(store, input.entity)
        if ('refusal' in named) return Promise.resolve(named.refusal)
        return Promise.resolve({
          ok: true,
          entity: entityView(named.entity),
          connections: store.connections(named.entity.id).map((c) => ({
            id: c.relationship.id,
            label: c.relationship.label,
            direction: c.direction,
            other: entityView(c.other),
            source: c.relationship.source,
            recordedAt: iso(c.relationship.recordedAt),
          })),
        })
      }),
  })
}

function recordRelationshipTool(store: KnowledgeStore, attribute: Attribute): CustomTool {
  return Tool.create({
    name: 'knowledge_record_relationship',
    description:
      'Remember how two entities connect, with a label knowledge_ontology lists (Ana works_at Acme, Ana leads Billing). Entities are found by name or id, or created. ' +
      'Returns JSON: { ok: true, relationship, from, to } or { ok: false, error, message }.',
    inputSchema: RecordRelationshipInput,
    handler: (raw: unknown, ctx?: KnowledgeToolContext): Promise<string> =>
      answer(store, async () => {
        const input = RecordRelationshipInput.parse(raw)
        const attributed = attribute(input, ctx)
        if ('refusal' in attributed) return attributed.refusal
        const end = (name: string, kind: string | undefined): EntityRef =>
          store.entity(name) === undefined
            ? { name, ...(kind === undefined ? {} : { kind }) }
            : { id: name }
        const recorded = await store.recordRelationship({
          from: end(input.from, input.from_kind),
          to: end(input.to, input.to_kind),
          label: input.label,
          source: attributed.source,
        })
        return {
          ok: true,
          relationship: {
            id: recorded.relationship.id,
            label: recorded.relationship.label,
            source: recorded.relationship.source,
            recordedAt: iso(recorded.relationship.recordedAt),
          },
          from: entityView(recorded.from),
          to: entityView(recorded.to),
        }
      }),
  })
}

function withdrawTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_withdraw',
    description:
      'Withdraw a fact or connection that no longer stands or was wrong, by its id: it stays in the history, marked, and leaves every answer. To correct a claim, record the new one with replaces_fact_id instead. ' +
      'Returns JSON: { ok: true, id, withdrawnAt } or { ok: false, error, message }.',
    inputSchema: WithdrawInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = WithdrawInput.parse(raw)
        const record = await store.withdraw(input.id, input.reason)
        return { ok: true, id: record.id, withdrawnAt: iso(record.withdrawnAt ?? Date.now()) }
      }),
  })
}

function mergeTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_merge',
    description:
      "Merge two records of the same entity (the same person under two names): the absorbed one's names become aliases and its records answer for the survivor. Undo with knowledge_unmerge. " +
      'Returns JSON: { ok: true, survivor, absorbed, fieldConflicts } or { ok: false, error, message }.',
    inputSchema: MergeInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = MergeInput.parse(raw)
        const survivor = entityNamed(store, input.survivor)
        if ('refusal' in survivor) return survivor.refusal
        const absorbed = entityNamed(store, input.absorbed)
        if ('refusal' in absorbed) return absorbed.refusal
        const merged = await store.merge({
          survivorId: survivor.entity.id,
          absorbedId: absorbed.entity.id,
          reason: input.reason,
        })
        return {
          ok: true,
          survivor: entityView(merged.survivor),
          absorbed: entityView(merged.absorbed),
          fieldConflicts: merged.fieldConflicts,
        }
      }),
  })
}

function unmergeTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_unmerge',
    description:
      'Undo a merge: the entity merged into another stands on its own again with its records, and the names it gave the survivor are taken back. ' +
      'Returns JSON: { ok: true, restored, survivor } or { ok: false, error, message }.',
    inputSchema: UnmergeInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = UnmergeInput.parse(raw)
        const done = await store.unmerge(input.id, input.reason)
        return {
          ok: true,
          restored: entityView(done.restored),
          survivor: entityView(done.survivor),
        }
      }),
  })
}

function ontologyTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_ontology',
    description:
      'Show the vocabulary of the knowledge store: the entity types with their fields, the relationship labels with the types they connect, records the vocabulary no longer covers and vault pages whose hand edit conflicts with the store. ' +
      'Returns JSON: { ok: true, name, entityTypes, relationships, diagnostics, conflicts }.',
    inputSchema: z.object({}),
    handler: (): Promise<string> =>
      answer(store, () => {
        const ontology = store.ontology()
        return Promise.resolve({
          ok: true,
          name: ontology.name,
          entityTypes: [...ontology.entityTypes.values()].map((t) => ({
            name: t.name,
            aliases: t.aliases,
            fields: t.fields,
          })),
          relationships: [...ontology.relationships.values()].map((r) => ({
            name: r.name,
            fromTypes: r.fromTypes,
            toTypes: r.toTypes,
          })),
          diagnostics: store.diagnostics(),
          conflicts: store.conflicts().map((c) => ({ ...c, detectedAt: iso(c.detectedAt) })),
        })
      }),
  })
}

function pinTool(
  store: KnowledgeStore,
  canApprove: (ctx: KnowledgeToolContext | undefined) => boolean,
): CustomTool {
  return Tool.create({
    name: 'knowledge_recall_pin',
    description:
      'Manage the summaries brought into a turn automatically when a message contains one of their triggers. Pin only words the owner approved in this conversation; list shows the pins, unpin removes one. ' +
      'Returns JSON: { ok: true, pin } / { ok: true, pins } or { ok: false, error, message }.',
    inputSchema: PinInput,
    handler: (raw: unknown, ctx?: KnowledgeToolContext): Promise<string> =>
      answer(store, async () => {
        const input = PinInput.parse(raw)
        if (input.action === 'list') return { ok: true, pins: store.pins().map(pinView) }
        if (!canApprove(ctx)) {
          return refusal(
            'not_allowed',
            'only the owner, in their own conversation, may change what is recalled automatically',
          )
        }
        if (input.action === 'unpin') {
          if (input.id === undefined) return refusal('bad_input', 'unpin needs id')
          return { ok: true, pin: pinView(await store.unpin(input.id)) }
        }
        if (input.summary === undefined || input.triggers === undefined) {
          return refusal('bad_input', 'pin needs summary and triggers')
        }
        let entityId: string | undefined
        if (input.entity !== undefined) {
          const named = entityNamed(store, input.entity)
          if ('refusal' in named) return named.refusal
          entityId = named.entity.id
        }
        const pin = await store.pin({
          summary: input.summary,
          triggers: input.triggers,
          ...(entityId === undefined ? {} : { entityId }),
        })
        return { ok: true, pin: pinView(pin) }
      }),
  })
}

function historyTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_history',
    description:
      "Show how one record changed over time, from the store's checkpoints, newest first: each version with when and why it changed. " +
      'Returns JSON: { ok: true, id, versions: [{ commit, at, message, record }] } or { ok: false, error, message }.',
    inputSchema: HistoryInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = HistoryInput.parse(raw)
        const versions = await store.history(input.id, input.limit)
        return {
          ok: true,
          id: input.id,
          versions: versions.map((v) => ({ ...v, at: iso(v.at) })),
        }
      }),
  })
}

function timelineTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_timeline',
    description:
      'Show the history of a person, organization, project or place, oldest first: when each fact was recorded and when a newer fact replaced it, and each commitment made and kept. ' +
      'Use it for "what changed", "since when" or "what did I know before". ' +
      'Returns JSON: { ok: true, entity, entries: [{ at, type, ... }], omitted } or { ok: false, error, message }.',
    inputSchema: TimelineInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, () => {
        const input = TimelineInput.parse(raw)
        const named = entityNamed(store, input.entity)
        if ('refusal' in named) return Promise.resolve(named.refusal)
        const { entity, entries } = store.timeline(named.entity.id)
        const since = input.since === undefined ? undefined : Date.parse(input.since)
        const until = input.until === undefined ? undefined : Date.parse(input.until)
        const filtered = entries.filter(
          (entry) =>
            (since === undefined || entry.at >= since) &&
            (until === undefined || entry.at < until) &&
            (input.claim_kind === undefined || claimKindOfEntry(entry) === input.claim_kind),
        )
        const limit = input.limit ?? DEFAULT_TIMELINE_LIMIT
        const shown = filtered.slice(-limit)
        return Promise.resolve({
          ok: true,
          entity: entityView(entity),
          entries: shown.map(timelineEntryView),
          omitted: filtered.length - shown.length,
        })
      }),
  })
}

/** The claim kind an entry is about, when it is about a claim. */
function claimKindOfEntry(entry: KnowledgeTimelineEntry): string | undefined {
  return entry.type === 'fact_recorded' ||
    entry.type === 'fact_superseded' ||
    entry.type === 'fact_withdrawn'
    ? claimKindOf(entry.fact)
    : undefined
}

/** One timeline entry as the model (and the explorer) reads it. */
// eslint-disable-next-line complexity -- one optional field after another
export function timelineEntryView(entry: KnowledgeTimelineEntry): Answer {
  const at = iso(entry.at)
  switch (entry.type) {
    case 'entity_created':
      return { at, type: entry.type }
    case 'fact_recorded':
      return {
        at,
        type: entry.type,
        factId: entry.fact.id,
        claimKind: claimKindOf(entry.fact),
        statement: entry.fact.statement,
        source: entry.fact.source,
        current: entry.fact.supersededBy === undefined && entry.fact.withdrawnAt === undefined,
      }
    case 'fact_superseded':
      return {
        at,
        type: entry.type,
        factId: entry.fact.id,
        statement: entry.fact.statement,
        replacedBy: { factId: entry.supersededBy.id, statement: entry.supersededBy.statement },
      }
    case 'commitment_recorded':
    case 'commitment_completed':
      return {
        at,
        type: entry.type,
        commitmentId: entry.commitment.id,
        direction: entry.commitment.direction,
        description: entry.commitment.description,
        ...(entry.commitment.dueDate === undefined ? {} : { dueDate: entry.commitment.dueDate }),
        ...(entry.type === 'commitment_recorded' ? { source: entry.commitment.source } : {}),
        ...(entry.type === 'commitment_completed' && entry.commitment.completionNote !== undefined
          ? { completionNote: entry.commitment.completionNote }
          : {}),
      }
    case 'fact_withdrawn':
      return {
        at,
        type: entry.type,
        factId: entry.fact.id,
        statement: entry.fact.statement,
        ...(entry.fact.withdrawReason === undefined ? {} : { reason: entry.fact.withdrawReason }),
      }
    case 'relationship_recorded':
    case 'relationship_withdrawn':
      return {
        at,
        type: entry.type,
        relationshipId: entry.relationship.id,
        label: entry.relationship.label,
        fromId: entry.relationship.fromId,
        toId: entry.relationship.toId,
        ...(entry.type === 'relationship_recorded' ? { source: entry.relationship.source } : {}),
        ...(entry.type === 'relationship_withdrawn' &&
        entry.relationship.withdrawReason !== undefined
          ? { reason: entry.relationship.withdrawReason }
          : {}),
      }
    case 'entity_merged':
      return {
        at,
        type: entry.type,
        absorbedId: entry.absorbed.id,
        absorbedName: entry.absorbed.name,
        ...(entry.absorbed.mergeReason === undefined ? {} : { reason: entry.absorbed.mergeReason }),
      }
  }
}

function recordFactTool(store: KnowledgeStore, attribute: Attribute): CustomTool {
  return Tool.create({
    name: 'knowledge_record_fact',
    description:
      'Remember one fact, preference, decision or event about a person, organization, project or place, with where it came from. ' +
      'The entity is found by name or alias, or created. To correct a fact, pass its id as replaces_fact_id. ' +
      'Returns JSON: { ok: true, entity, fact, entityCreated } or { ok: false, error, message }.',
    inputSchema: RecordFactInput,
    handler: (raw: unknown, ctx?: KnowledgeToolContext): Promise<string> =>
      answer(store, async () => {
        const input = RecordFactInput.parse(raw)
        const attributed = attribute(input, ctx)
        if ('refusal' in attributed) return attributed.refusal
        const recorded = await store.recordFact({
          entity: entityRef(input),
          statement: input.statement,
          ...(input.claim_kind === undefined ? {} : { claimKind: input.claim_kind }),
          ...(input.held_by === undefined ? {} : { heldBy: input.held_by }),
          ...(input.assertion_origin === undefined
            ? {}
            : { assertionOrigin: input.assertion_origin }),
          source: attributed.source,
          ...(input.replaces_fact_id === undefined ? {} : { supersedes: input.replaces_fact_id }),
        })
        return {
          ok: true,
          entity: entityView(recorded.entity),
          fact: factView(recorded.fact),
          entityCreated: recorded.entityCreated,
        }
      }),
  })
}

function recordCommitmentTool(store: KnowledgeStore, attribute: Attribute): CustomTool {
  return Tool.create({
    name: 'knowledge_record_commitment',
    description:
      'Remember a promise between the owner and someone: what the owner owes them, or what they owe the owner. ' +
      'Returns JSON: { ok: true, entity, commitment, entityCreated } or { ok: false, error, message }.',
    inputSchema: RecordCommitmentInput,
    handler: (raw: unknown, ctx?: KnowledgeToolContext): Promise<string> =>
      answer(store, async () => {
        const input = RecordCommitmentInput.parse(raw)
        const attributed = attribute(input, ctx)
        if ('refusal' in attributed) return attributed.refusal
        const recorded = await store.recordCommitment({
          entity: entityRef(input),
          direction: input.direction,
          description: input.description,
          ...(input.due_date === undefined ? {} : { dueDate: input.due_date }),
          source: attributed.source,
        })
        return {
          ok: true,
          entity: entityView(recorded.entity),
          commitment: commitmentView(recorded.commitment, recorded.entity),
          entityCreated: recorded.entityCreated,
        }
      }),
  })
}

function lookupTool(store: KnowledgeStore, maxResults: number): CustomTool {
  return Tool.create({
    name: 'knowledge_lookup',
    description:
      'Look up what is remembered about a person, organization, project or place: its current facts, each with its source and date, and its open commitments. ' +
      'Returns JSON: { ok: true, entities: [{ id, kind, name, aliases, facts, openCommitments }] }.',
    inputSchema: LookupInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, () => {
        const input = LookupInput.parse(raw)
        const found = store.findEntities(input.query, input.kind).slice(0, maxResults)
        const entities = found.map((entity) => {
          const profile = store.profile(entity.id)
          return {
            ...entityView(entity),
            facts: profile.facts.map(factView),
            openCommitments: profile.openCommitments.map((c) => commitmentView(c, entity)),
          }
        })
        return Promise.resolve({ ok: true, entities })
      }),
  })
}

function openCommitmentsTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_open_commitments',
    description:
      'List open commitments, those with the nearest due date first; optionally only with one entity or in one direction. ' +
      'Returns JSON: { ok: true, commitments: [{ id, entity, direction, description, dueDate, source, recordedAt }] } or { ok: false, error, message }.',
    inputSchema: OpenCommitmentsInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, () => {
        const input = OpenCommitmentsInput.parse(raw)
        const scope = input.entity === undefined ? undefined : entityNamed(store, input.entity)
        if (scope !== undefined && 'refusal' in scope) return Promise.resolve(scope.refusal)
        const commitments = store.openCommitments({
          ...(scope === undefined ? {} : { entityId: scope.entity.id }),
          ...(input.direction === undefined ? {} : { direction: input.direction }),
        })
        return Promise.resolve({
          ok: true,
          commitments: commitments.map((c) => commitmentView(c, store.entity(c.entityId))),
        })
      }),
  })
}

function completeCommitmentTool(store: KnowledgeStore): CustomTool {
  return Tool.create({
    name: 'knowledge_complete_commitment',
    description:
      'Mark an open commitment done, by its id. Returns JSON: { ok: true, commitment } or { ok: false, error, message }.',
    inputSchema: CompleteInput,
    handler: (raw: unknown): Promise<string> =>
      answer(store, async () => {
        const input = CompleteInput.parse(raw)
        const done = await store.completeCommitment(
          input.id,
          input.note === undefined ? {} : { note: input.note },
        )
        return { ok: true, commitment: commitmentView(done, store.entity(done.entityId)) }
      }),
  })
}

/** The one entity `nameOrId` names: an id, else the single exact or partial name match. */
function entityNamed(
  store: KnowledgeStore,
  nameOrId: string,
): { entity: KnowledgeEntity } | { refusal: Answer } {
  const byId = store.entity(nameOrId)
  if (byId !== undefined) return { entity: byId }
  const matches = store.findEntities(nameOrId)
  const first = matches.at(0)
  if (first === undefined) {
    return { refusal: refusal('not_found', `no entity named ${JSON.stringify(nameOrId)}`) }
  }
  if (matches.length === 1) return { entity: first }
  const listed = matches.map((m) => `${m.id} (${m.name})`).join(', ')
  return {
    refusal: refusal(
      'ambiguous',
      `${JSON.stringify(nameOrId)} names several entities: ${listed}; give the id`,
    ),
  }
}

/**
 * Reads the vault's hand edits into the store, runs `work` and answers its value as JSON; a refusal
 * of the store becomes `{ ok: false }`, anything else is thrown.
 */
async function answer(store: KnowledgeStore, work: () => Promise<Answer>): Promise<string> {
  try {
    await store.reconcileVault()
    return JSON.stringify(await work())
  } catch (error) {
    if (error instanceof KnowledgeError) {
      return JSON.stringify(refusal((error.code ?? 'KNOWLEDGE_ERROR').toLowerCase(), error.message))
    }
    throw error
  }
}

function refusal(error: string, message: string): Answer {
  return { ok: false, error, message }
}

function entityRef(input: EntityFields): EntityRef {
  return {
    name: input.entity,
    ...(input.kind === undefined ? {} : { kind: input.kind }),
    ...(input.aliases === undefined ? {} : { aliases: input.aliases }),
  }
}

const iso = (ms: number): string => new Date(ms).toISOString()

function entityView(entity: KnowledgeEntity): Answer {
  return {
    id: entity.id,
    kind: entity.kind,
    name: entity.name,
    aliases: entity.aliases,
    ...(entity.fields === undefined || Object.keys(entity.fields).length === 0
      ? {}
      : { fields: entity.fields }),
  }
}

function pinView(pin: KnowledgePin): Answer {
  return {
    id: pin.id,
    summary: pin.summary,
    triggers: pin.triggers,
    ...(pin.entityId === undefined ? {} : { entityId: pin.entityId }),
    createdAt: iso(pin.createdAt),
  }
}

function factView(fact: KnowledgeFact): Answer {
  const origin = assertionOriginOf(fact)
  return {
    id: fact.id,
    claimKind: claimKindOf(fact),
    ...(fact.heldBy === undefined ? {} : { heldBy: fact.heldBy }),
    ...(origin === 'source' ? {} : { assertionOrigin: origin }),
    statement: fact.statement,
    source: fact.source,
    recordedAt: iso(fact.recordedAt),
  }
}

function commitmentView(
  commitment: KnowledgeCommitment,
  entity: KnowledgeEntity | undefined,
): Answer {
  return {
    id: commitment.id,
    entity: entity === undefined ? commitment.entityId : entity.name,
    direction: commitment.direction,
    description: commitment.description,
    ...(commitment.dueDate === undefined ? {} : { dueDate: commitment.dueDate }),
    status: commitment.status,
    source: commitment.source,
    recordedAt: iso(commitment.recordedAt),
    ...(commitment.completedAt === undefined ? {} : { completedAt: iso(commitment.completedAt) }),
    ...(commitment.completionNote === undefined
      ? {}
      : { completionNote: commitment.completionNote }),
  }
}
