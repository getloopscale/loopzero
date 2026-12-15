/**
 * The questions a knowledge store answers, over any loaded state: the whole of it for the store
 * itself, or what one principal may read for shared knowledge (`knowledge-shared.ts`).
 */
import { activityOf, timelineOf } from './knowledge-activity.js'
import type { KnowledgeState } from './knowledge-file.js'
import { resolveEntityType, type KnowledgeOntology } from './knowledge-ontology.js'
import type {
  EntityProfile,
  KnowledgeConnection,
  KnowledgeReader,
  OpenCommitmentFilter,
} from './knowledge-store.js'
import {
  KnowledgeInputError,
  KnowledgeNotFoundError,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
} from './knowledge-types.js'
import { isCurrentFact, survivorOf, vaultPathIn } from './knowledge-vault.js'
import { entityVersion } from './knowledge-version.js'

/**
 * The reading half of a store over `state`. `whole` is the state versions are taken from, when
 * `state` leaves part of it out: a write is checked against everything the store holds.
 */
export function readerOf(
  state: () => KnowledgeState,
  ontology: () => KnowledgeOntology,
  whole: () => KnowledgeState = state,
): KnowledgeReader {
  return {
    entities: () => [...state().entities.values()].filter((e) => e.mergedInto === undefined),
    entity: (id) => state().entities.get(id),
    findEntities: (query, kind) =>
      findEntities(state(), query, kind === undefined ? undefined : typeName(ontology(), kind)),
    profile: (entityId) => profileOf(state(), entityId, whole()),
    openCommitments: (filter = {}) => openCommitments(state(), filter),
    connections: (entityId) => connectionsOf(state(), entityId),
    pins: () => [...state().pins.values()],
    snapshot: state,
    ontology,
    vaultPath: (entity) => vaultPathIn(ontology(), entity),
    conflicts: () =>
      [...state().projection].flatMap(([path, page]) =>
        page.conflict === undefined
          ? []
          : [{ path, detectedAt: page.conflict.detectedAt, copy: page.conflict.copy }],
      ),
    diagnostics: () => diagnosticsOf(state(), ontology()),
    timeline: (entityId) => timelineOf(state(), entityId),
    activity: (query) => activityOf(state(), query),
  }
}

/** Lowercase, accents removed, one space between words: how names are compared. */
export function normalizeName(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

export function namesOf(entity: KnowledgeEntity): string[] {
  return [entity.name, ...entity.aliases].map(normalizeName)
}

/** The canonical type name `kind` stands for, or {@link KnowledgeInputError}. */
export function typeName(terms: KnowledgeOntology, kind: string): string {
  const definition = resolveEntityType(terms, kind)
  if (definition === undefined) {
    throw new KnowledgeInputError(
      `kind must be an entity type of the ontology (${[...terms.entityTypes.keys()].join(', ')}), got ${JSON.stringify(kind)}`,
    )
  }
  return definition.name
}

function findEntities(
  state: KnowledgeState,
  query: string,
  kind?: KnowledgeEntityKind,
): KnowledgeEntity[] {
  const needle = normalizeName(query)
  if (needle.length === 0) return []
  const candidates = [...state.entities.values()].filter(
    (e) => e.mergedInto === undefined && (kind === undefined || e.kind === kind),
  )
  const exact = candidates.filter((e) => namesOf(e).includes(needle))
  const partial = candidates.filter(
    (e) => !exact.includes(e) && namesOf(e).some((name) => name.includes(needle)),
  )
  return [...exact, ...partial]
}

function profileOf(state: KnowledgeState, entityId: string, whole: KnowledgeState): EntityProfile {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const facts = [...state.facts.values()].filter(
    (f) => survivorOf(state, f.entityId)?.id === entity.id && isCurrentFact(f),
  )
  return {
    entity,
    facts,
    openCommitments: openCommitments(state, { entityId: entity.id }),
    version: entityVersion(whole, entity.id) ?? '',
  }
}

function connectionsOf(state: KnowledgeState, entityId: string): KnowledgeConnection[] {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const connections: KnowledgeConnection[] = []
  for (const relationship of state.relationships.values()) {
    if (relationship.withdrawnAt !== undefined) continue
    const from = survivorOf(state, relationship.fromId)
    const to = survivorOf(state, relationship.toId)
    if (from === undefined || to === undefined) continue
    if (from.id === entity.id) connections.push({ relationship, direction: 'outgoing', other: to })
    else if (to.id === entity.id)
      connections.push({ relationship, direction: 'incoming', other: from })
  }
  return connections
}

function openCommitments(
  state: KnowledgeState,
  filter: OpenCommitmentFilter,
): KnowledgeCommitment[] {
  const scope =
    filter.entityId === undefined
      ? undefined
      : (survivorOf(state, filter.entityId)?.id ?? filter.entityId)
  const open = [...state.commitments.values()].filter(
    (c) =>
      c.status === 'open' &&
      (scope === undefined || survivorOf(state, c.entityId)?.id === scope) &&
      (filter.direction === undefined || c.direction === filter.direction),
  )
  open.sort((a, b) => {
    if (a.dueDate === b.dueDate) return a.recordedAt - b.recordedAt
    if (a.dueDate === undefined) return 1
    if (b.dueDate === undefined) return -1
    return a.dueDate < b.dueDate ? -1 : 1
  })
  return open
}

function diagnosticsOf(state: KnowledgeState, terms: KnowledgeOntology): string[] {
  const lines: string[] = []
  for (const entity of state.entities.values()) {
    if (!terms.entityTypes.has(entity.kind)) {
      lines.push(
        `${entity.id} (${entity.name}) has the type ${entity.kind}, which the ontology does not declare; its page is filed under other/`,
      )
    }
  }
  for (const edge of state.relationships.values()) {
    if (!terms.relationships.has(edge.label)) {
      lines.push(`${edge.id} has the label ${edge.label}, which the ontology does not declare`)
    }
  }
  return lines
}
