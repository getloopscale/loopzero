/**
 * The agent-facing side of the knowledge store: six `knowledge_*` tools through which the agent
 * records what it learns about people and commitments, and reads it back with where it came from.
 *
 * Provenance is not left to the model: a record made in a conversation carries that conversation's
 * id, which the tool reads from the run (`ctx.threadId`), and the model adds only the words it took
 * the record from (`excerpt`) or the page it read it on (`source_url`).
 */
import { Tool, type CustomTool } from 'loopzero-sdk'
import { z } from 'zod'

import type { EntityRef, KnowledgeStore, KnowledgeTimelineEntry } from './knowledge-store.js'
import {
  claimKindOf,
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_CLAIM_KINDS,
  KNOWLEDGE_ENTITY_KINDS,
  KnowledgeError,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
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
}

export const KNOWLEDGE_TOOL_NAMES = [
  'knowledge_record_fact',
  'knowledge_record_commitment',
  'knowledge_lookup',
  'knowledge_open_commitments',
  'knowledge_complete_commitment',
  'knowledge_timeline',
] as const

const DEFAULT_MAX_LOOKUP_RESULTS = 5

const entityShape = {
  entity: z.string().min(1).describe('The name of the person, organization, project or place.'),
  kind: z
    .enum(KNOWLEDGE_ENTITY_KINDS)
    .optional()
    .describe('What the entity is; give it the first time.'),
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
  readonly kind?: (typeof KNOWLEDGE_ENTITY_KINDS)[number]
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
      'fact (default): a role, employer, place or relationship; preference: what someone likes or wants; decision: a choice that was made; event: something that happened.',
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
  kind: z.enum(KNOWLEDGE_ENTITY_KINDS).optional(),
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
  ]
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
      answer(() => {
        const input = TimelineInput.parse(raw)
        const named = entityNamed(store, input.entity)
        if ('refusal' in named) return Promise.resolve(named.refusal)
        const { entity, entries } = store.timeline(named.entity.id)
        const limit = input.limit ?? DEFAULT_TIMELINE_LIMIT
        const shown = entries.slice(-limit)
        return Promise.resolve({
          ok: true,
          entity: entityView(entity),
          entries: shown.map(timelineEntryView),
          omitted: entries.length - shown.length,
        })
      }),
  })
}

/** One timeline entry as the model (and the explorer) reads it. */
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
        current: entry.fact.supersededBy === undefined,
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
      answer(async () => {
        const input = RecordFactInput.parse(raw)
        const attributed = attribute(input, ctx)
        if ('refusal' in attributed) return attributed.refusal
        const recorded = await store.recordFact({
          entity: entityRef(input),
          statement: input.statement,
          ...(input.claim_kind === undefined ? {} : { claimKind: input.claim_kind }),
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
      answer(async () => {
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
      answer(() => {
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
      answer(() => {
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
      answer(async () => {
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

/** Runs `work` and answers its value as JSON; a refusal of the store becomes `{ ok: false }`, anything else is thrown. */
async function answer(work: () => Promise<Answer>): Promise<string> {
  try {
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
  return { id: entity.id, kind: entity.kind, name: entity.name, aliases: entity.aliases }
}

function factView(fact: KnowledgeFact): Answer {
  return {
    id: fact.id,
    claimKind: claimKindOf(fact),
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
