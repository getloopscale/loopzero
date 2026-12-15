/** What happened in a knowledge state, as dated events: about one entity, or all of it. */
import type { KnowledgeState } from './knowledge-file.js'
import type {
  KnowledgeActivityEntry,
  KnowledgeActivityQuery,
  KnowledgeTimeline,
  KnowledgeTimelineEntry,
} from './knowledge-store.js'
import { KnowledgeInputError, KnowledgeNotFoundError } from './knowledge-types.js'
import { survivorOf } from './knowledge-vault.js'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 500

const TIMELINE_ORDER: Readonly<Record<KnowledgeTimelineEntry['type'], number>> = {
  entity_created: 0,
  fact_recorded: 1,
  commitment_recorded: 1,
  relationship_recorded: 1,
  entity_merged: 1,
  fact_superseded: 2,
  fact_withdrawn: 2,
  relationship_withdrawn: 2,
  commitment_completed: 3,
}

/** The events of the records about the entities `includes` accepts, in no order. */
// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one branch per kind of event a record can tell
function eventsOf(
  state: KnowledgeState,
  includes: (entityId: string) => boolean,
): KnowledgeTimelineEntry[] {
  const entries: KnowledgeTimelineEntry[] = []
  for (const entity of state.entities.values()) {
    if (!includes(entity.id)) continue
    entries.push({ type: 'entity_created', at: entity.createdAt, entity })
    if (entity.mergedInto !== undefined) {
      entries.push({
        type: 'entity_merged',
        at: entity.mergedAt ?? entity.updatedAt,
        absorbed: entity,
      })
    }
  }
  for (const fact of state.facts.values()) {
    if (!includes(fact.entityId)) continue
    entries.push({ type: 'fact_recorded', at: fact.recordedAt, fact })
    const replacement =
      fact.supersededBy === undefined ? undefined : state.facts.get(fact.supersededBy)
    if (replacement !== undefined) {
      entries.push({
        type: 'fact_superseded',
        at: fact.supersededAt ?? replacement.recordedAt,
        fact,
        supersededBy: replacement,
      })
    }
    if (fact.withdrawnAt !== undefined)
      entries.push({ type: 'fact_withdrawn', at: fact.withdrawnAt, fact })
  }
  for (const commitment of state.commitments.values()) {
    if (!includes(commitment.entityId)) continue
    entries.push({ type: 'commitment_recorded', at: commitment.recordedAt, commitment })
    if (commitment.completedAt !== undefined) {
      entries.push({ type: 'commitment_completed', at: commitment.completedAt, commitment })
    }
  }
  for (const relationship of state.relationships.values()) {
    if (!includes(relationship.fromId) && !includes(relationship.toId)) continue
    entries.push({ type: 'relationship_recorded', at: relationship.recordedAt, relationship })
    if (relationship.withdrawnAt !== undefined) {
      entries.push({ type: 'relationship_withdrawn', at: relationship.withdrawnAt, relationship })
    }
  }
  return entries
}

export function timelineOf(state: KnowledgeState, entityId: string): KnowledgeTimeline {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const entries = eventsOf(state, (id) => survivorOf(state, id)?.id === entity.id).filter(
    // The timeline is of the surviving entity: one merged into it has its merge there, not its start.
    (entry) => entry.type !== 'entity_created' || entry.entity.id === entity.id,
  )
  // Stable: records made at the same moment keep the order they were stored in.
  entries.sort((a, b) => a.at - b.at || TIMELINE_ORDER[a.type] - TIMELINE_ORDER[b.type])
  return { entity, entries }
}

/** The record an event is about. */
function recordIdOf(entry: KnowledgeTimelineEntry): string {
  if ('entity' in entry) return entry.entity.id
  if ('absorbed' in entry) return entry.absorbed.id
  if ('fact' in entry) return entry.fact.id
  return 'commitment' in entry ? entry.commitment.id : entry.relationship.id
}

/** Sorts as text the way the events do: the time, what happened, the record. */
function cursorOf(entry: KnowledgeTimelineEntry): string {
  const at = String(entry.at).padStart(16, '0')
  return `${at}:${String(TIMELINE_ORDER[entry.type])}:${entry.type}:${recordIdOf(entry)}`
}

const byCursor = (a: KnowledgeActivityEntry, b: KnowledgeActivityEntry): number => {
  if (a.cursor === b.cursor) return 0
  return a.cursor < b.cursor ? -1 : 1
}

export function activityOf(
  state: KnowledgeState,
  { since, after, limit = DEFAULT_LIMIT }: KnowledgeActivityQuery = {},
): KnowledgeActivityEntry[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new KnowledgeInputError(
      `limit must be an integer from 1 to ${String(MAX_LIMIT)}, got ${String(limit)}`,
    )
  }
  return eventsOf(state, () => true)
    .filter((entry) => since === undefined || entry.at >= since)
    .map((entry) => ({ ...entry, cursor: cursorOf(entry) }))
    .filter((entry) => after === undefined || entry.cursor > after)
    .sort(byCursor)
    .slice(0, limit)
}
