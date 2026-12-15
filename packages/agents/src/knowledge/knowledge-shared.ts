/**
 * Knowledge several people or agents share. Each scope is a store of its own, with its own file,
 * vault and index, and a principal sees a scope through the role it has there. What a role may not
 * read is taken out of the state before anything is built from it, so a profile, a timeline or a
 * search index over the view cannot hold it.
 */
import type { KnowledgeState } from './knowledge-file.js'
import type { KnowledgeRecordKind } from './knowledge-index.js'
import { namesOf, normalizeName, readerOf } from './knowledge-reader.js'
import type { EntityRef, KnowledgeStore } from './knowledge-store.js'
import { KnowledgeError, KnowledgeInputError, KnowledgeNotFoundError } from './knowledge-types.js'

/** What a role is given access to: the kinds of records, and the pins. */
export type KnowledgeItemKind = KnowledgeRecordKind | 'pin'

const ITEM_KINDS = ['entity', 'fact', 'commitment', 'relationship', 'pin'] as const

/**
 * What a principal may do in a scope: `reader` reads everything, `editor` also writes everything,
 * and a list by kind gives each one its access. A kind left out is hidden. Entities can always be
 * read, because every other record is about one; `entity: 'write'` is what lets a principal create,
 * rename and merge them.
 */
export type KnowledgeRole =
  | 'reader'
  | 'editor'
  | Readonly<Partial<Record<KnowledgeItemKind, 'read' | 'write'>>>

/** A principal asked for a scope it has no role in, or for something its role does not allow. */
export class KnowledgeAccessError extends KnowledgeError {
  override readonly name = 'KnowledgeAccessError'

  constructor(detail: string) {
    super(detail, { code: 'KNOWLEDGE_ACCESS_DENIED', isRetryable: false })
  }
}

export interface CreateSharedKnowledgeOptions {
  /** One store per scope, by the scope's name. */
  readonly scopes: Readonly<Record<string, KnowledgeStore>>
  /** The role of each principal in each scope. One with no role in a scope cannot open it. */
  readonly principals: Readonly<Record<string, Readonly<Record<string, KnowledgeRole>>>>
}

export interface SharedKnowledge {
  /** The scopes `principal` has a role in, in the order they were given. */
  scopesOf(principal: string): string[]
  /**
   * The scope as `principal` may use it: a store like any other, for `createKnowledgeTools`,
   * `createKnowledgeIndex` and the rest. Keep one index file per role and scope, since an index
   * holds what its store shows. A write the role does not allow rejects with
   * {@link KnowledgeAccessError}; opening a scope without a role in it throws the same error.
   */
  open(principal: string, scope: string): KnowledgeStore
}

/** Own properties only, so a principal named `constructor` has no role. */
function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

export function createSharedKnowledge({
  scopes,
  principals,
}: CreateSharedKnowledgeOptions): SharedKnowledge {
  for (const [principal, roles] of Object.entries(principals)) {
    const unknown = Object.keys(roles).find((scope) => own(scopes, scope) === undefined)
    if (unknown !== undefined) {
      throw new KnowledgeInputError(`${principal} has a role in ${unknown}, which is not a scope`)
    }
  }
  const roleOf = (principal: string, scope: string): KnowledgeRole | undefined =>
    own(own(principals, principal) ?? {}, scope)
  return {
    scopesOf: (principal) =>
      Object.keys(scopes).filter((scope) => roleOf(principal, scope) !== undefined),
    open: (principal, scope) => {
      const role = roleOf(principal, scope)
      const store = own(scopes, scope)
      // The same answer for both, so it does not tell which scopes exist.
      if (role === undefined || store === undefined) {
        throw new KnowledgeAccessError(`${principal} has no role in the scope ${scope}`)
      }
      return viewOf(store, new Permissions(principal, scope, role))
    },
  }
}

class Permissions {
  constructor(
    private readonly principal: string,
    private readonly scope: string,
    private readonly role: KnowledgeRole,
  ) {}

  reads(kind: KnowledgeItemKind): boolean {
    return kind === 'entity' || typeof this.role === 'string' || own(this.role, kind) !== undefined
  }

  writes(kind: KnowledgeItemKind): boolean {
    if (typeof this.role === 'string') return this.role === 'editor'
    return own(this.role, kind) === 'write'
  }

  requireWrite(...kinds: readonly KnowledgeItemKind[]): void {
    const refused = kinds.find((kind) => !this.writes(kind))
    if (refused === undefined) return
    throw new KnowledgeAccessError(
      `${this.principal} may not write a ${refused} in the scope ${this.scope}`,
    )
  }
}

/** `state` without the kinds the role does not read. */
function visible(state: KnowledgeState, may: Permissions): KnowledgeState {
  const of = <T>(kind: KnowledgeItemKind, records: ReadonlyMap<string, T>): Map<string, T> =>
    new Map(may.reads(kind) ? records : [])
  return {
    ...state,
    facts: of('fact', state.facts),
    commitments: of('commitment', state.commitments),
    relationships: of('relationship', state.relationships),
    pins: of('pin', state.pins),
  }
}

function holds(state: KnowledgeState, id: string): boolean {
  const { entities, facts, commitments, relationships, pins } = state
  return [entities, facts, commitments, relationships, pins].some((records) => records.has(id))
}

function viewOf(store: KnowledgeStore, may: Permissions): KnowledgeStore {
  let seen: { whole: KnowledgeState; part: KnowledgeState } | undefined
  // One object per state of the store, which is how an index knows it is up to date.
  const state = (): KnowledgeState => {
    const whole = store.snapshot()
    if (seen?.whole !== whole) seen = { whole, part: visible(whole, may) }
    return seen.part
  }
  /** A role that may not write entities names one that exists, and adds nothing to it. */
  const existing = (ref: EntityRef): EntityRef => {
    if (may.writes('entity') || 'id' in ref) return ref
    if (ref.aliases !== undefined || ref.fields !== undefined) may.requireWrite('entity')
    const name = normalizeName(ref.name)
    const matches = store.findEntities(ref.name, ref.kind).filter((e) => namesOf(e).includes(name))
    const first = matches.at(0)
    if (first === undefined) may.requireWrite('entity')
    // A name several entities answer to is left as it is, for the store to refuse.
    return first !== undefined && matches.length === 1 ? { id: first.id } : ref
  }
  const kindOf = (id: string): 'fact' | 'relationship' => {
    if (state().facts.has(id)) return 'fact'
    if (state().relationships.has(id)) return 'relationship'
    throw new KnowledgeNotFoundError('record', id)
  }
  return {
    ...readerOf(
      state,
      () => store.ontology(),
      () => store.snapshot(),
    ),
    history: async (id, limit) => {
      if (!holds(state(), id)) throw new KnowledgeNotFoundError('record', id)
      return store.history(id, limit)
    },
    reconcileVault: () => store.reconcileVault(),
    restore: async (commit) => {
      may.requireWrite(...ITEM_KINDS)
      return store.restore(commit)
    },
    recordFact: async (input) => {
      may.requireWrite('fact')
      return store.recordFact({ ...input, entity: existing(input.entity) })
    },
    recordCommitment: async (input) => {
      may.requireWrite('commitment')
      return store.recordCommitment({ ...input, entity: existing(input.entity) })
    },
    completeCommitment: async (id, options) => {
      may.requireWrite('commitment')
      return store.completeCommitment(id, options)
    },
    recordRelationship: async (input) => {
      may.requireWrite('relationship')
      return store.recordRelationship({
        ...input,
        from: existing(input.from),
        to: existing(input.to),
      })
    },
    withdraw: async (id, reason, options) => {
      may.requireWrite(kindOf(id))
      return store.withdraw(id, reason, options)
    },
    merge: async (input) => {
      may.requireWrite('entity')
      return store.merge(input)
    },
    unmerge: async (absorbedId, reason, options) => {
      may.requireWrite('entity')
      return store.unmerge(absorbedId, reason, options)
    },
    pin: async (input) => {
      may.requireWrite('pin')
      return store.pin(input)
    },
    unpin: async (id) => {
      may.requireWrite('pin')
      return store.unpin(id)
    },
  }
}
