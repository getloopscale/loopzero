/** The version of what a store holds about an entity, so a writer can tell that it changed. */
import type { KnowledgeState } from './knowledge-file.js'
import { KnowledgeConflictError } from './knowledge-types.js'
import { hashText, survivorOf } from './knowledge-vault.js'

/** JSON with the keys in order, so a record reads the same before it is saved and after it is loaded. */
function canonical(records: readonly unknown[]): string {
  return JSON.stringify(records, (_key, value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  )
}

/**
 * A hash of the entity, those merged into it and every fact, commitment and relationship about them.
 * It is taken from the records, so it also moves with a hand edit of the vault and a restore.
 */
export function entityVersion(state: KnowledgeState, entityId: string): string | undefined {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) return undefined
  const owned = (id: string): boolean => survivorOf(state, id)?.id === entity.id
  const records = [
    ...[...state.entities.values()].filter((e) => owned(e.id)),
    ...[...state.facts.values()].filter((f) => owned(f.entityId)),
    ...[...state.commitments.values()].filter((c) => owned(c.entityId)),
    ...[...state.relationships.values()].filter((r) => owned(r.fromId) || owned(r.toId)),
  ]
  records.sort((a, b) => (a.id < b.id ? -1 : 1))
  return hashText(canonical(records))
}

/** {@link KnowledgeConflictError} unless `expected`, when given, is the entity's version in `state`. */
export function checkVersion(
  state: KnowledgeState,
  entityId: string,
  expected: string | undefined,
): void {
  if (expected === undefined) return
  const held = entityVersion(state, entityId)
  if (held === expected) return
  throw new KnowledgeConflictError(
    held === undefined
      ? 'the write expects an entity the store does not have'
      : `${entityId} changed since version ${expected}; read its profile again`,
  )
}
