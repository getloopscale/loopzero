/**
 * Durable knowledge about the people, organizations and projects an assistant's owner deals with,
 * the commitments between them and the typed connections among them, every record carrying where
 * it came from and when. The record types are in `knowledge-types.ts`; the file format in
 * `knowledge-file.ts`; the vocabulary in `knowledge-ontology.ts`; the Markdown vault in
 * `knowledge-vault.ts` and how hand edits of it come back in `knowledge-vault-reconcile.ts`.
 */

/* eslint-disable security/detect-non-literal-fs-filename --
   the paths stat'ed, read and written here are the store file the caller chose, its ontology file
   and the pages and conflict copies under its vault directory */
import { statSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { withFileLock } from 'loopzero-sdk/persistence'

import type { KnowledgeCheckpoint, KnowledgeCheckpoints } from './knowledge-checkpoints.js'
import {
  DUE_DATE_PATTERN,
  loadKnowledge,
  parseKnowledge,
  saveKnowledge,
  type KnowledgeState,
  type ProjectedPage,
} from './knowledge-file.js'
import {
  fieldProblem,
  KNOWLEDGE_ONTOLOGY_FILE,
  loadKnowledgeOntology,
  resolveEntityType,
  type KnowledgeOntology,
} from './knowledge-ontology.js'
import {
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_ASSERTION_ORIGINS,
  KNOWLEDGE_CLAIM_KINDS,
  KnowledgeConflictError,
  KnowledgeError,
  KnowledgeInputError,
  KnowledgeNotFoundError,
  KnowledgeVaultConflictError,
  type CommitmentDirection,
  type KnowledgeAssertionOrigin,
  type KnowledgeClaimKind,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
  type KnowledgeFact,
  type KnowledgeFieldValue,
  type KnowledgePin,
  type KnowledgeRelationship,
  type KnowledgeSource,
  type KnowledgeVaultConflictItem,
} from './knowledge-types.js'
import {
  hashText,
  isCurrentFact,
  KNOWLEDGE_CONFLICTS_DIRECTORY,
  KNOWLEDGE_VAULT_DIRECTORY,
  listVaultPages,
  projectionOf,
  readIfPresent,
  renderKnowledgeVault,
  survivorOf,
  vaultPathIn,
  writeKnowledgeVault,
  type RenderedPage,
} from './knowledge-vault.js'
import { readVaultEdits, type VaultOperation } from './knowledge-vault-reconcile.js'

/** An entity named by id, or by name (found by name or alias, created when no entity has it). */
export type EntityRef =
  | { readonly id: string }
  | {
      readonly name: string
      /** An entity type of the ontology, or one of its aliases. Default `other` when created. */
      readonly kind?: KnowledgeEntityKind
      readonly aliases?: readonly string[]
      /** Values of the type's fields: set on a new entity, and added to or replaced on a found one. */
      readonly fields?: Readonly<Record<string, KnowledgeFieldValue>>
    }

export interface RecordFactInput {
  readonly entity: EntityRef
  readonly statement: string
  /** What kind of claim the statement is. Default `fact`. */
  readonly claimKind?: KnowledgeClaimKind
  /** Who asserts it. Default `source`. */
  readonly assertionOrigin?: KnowledgeAssertionOrigin
  /** For a belief, required: who holds it (`owner` for the owner's own view). Refused on any other kind. */
  readonly heldBy?: string
  readonly source: KnowledgeSource
  /** The id of a current fact about the same entity that this one replaces. */
  readonly supersedes?: string
}

export interface RecordCommitmentInput {
  readonly entity: EntityRef
  readonly direction: CommitmentDirection
  readonly description: string
  /** `YYYY-MM-DD`. */
  readonly dueDate?: string
  readonly source: KnowledgeSource
}

export interface RecordRelationshipInput {
  readonly from: EntityRef
  readonly to: EntityRef
  /** A relationship type the ontology declares. */
  readonly label: string
  readonly source: KnowledgeSource
}

export interface MergeInput {
  /** The entity that stays. */
  readonly survivorId: string
  /** The entity that becomes part of it; kept in the file, pointing at the survivor. */
  readonly absorbedId: string
  readonly reason: string
}

export interface PinInput {
  readonly summary: string
  readonly triggers: readonly string[]
  readonly entityId?: string
}

/** Everything held about one entity. */
export interface EntityProfile {
  readonly entity: KnowledgeEntity
  /** The facts neither replaced nor withdrawn, oldest first, including those of entities merged into it. */
  readonly facts: readonly KnowledgeFact[]
  readonly openCommitments: readonly KnowledgeCommitment[]
}

/** One connection of an entity: the edge, which way it points from the entity, and the entity at the other end. */
export interface KnowledgeConnection {
  readonly relationship: KnowledgeRelationship
  readonly direction: 'outgoing' | 'incoming'
  readonly other: KnowledgeEntity
}

/** One dated event in the history of an entity. */
export type KnowledgeTimelineEntry =
  | { readonly type: 'entity_created'; readonly at: number; readonly entity: KnowledgeEntity }
  | { readonly type: 'fact_recorded'; readonly at: number; readonly fact: KnowledgeFact }
  | {
      readonly type: 'fact_superseded'
      readonly at: number
      readonly fact: KnowledgeFact
      /** The fact that replaced it. */
      readonly supersededBy: KnowledgeFact
    }
  | { readonly type: 'fact_withdrawn'; readonly at: number; readonly fact: KnowledgeFact }
  | {
      readonly type: 'commitment_recorded'
      readonly at: number
      readonly commitment: KnowledgeCommitment
    }
  | {
      readonly type: 'commitment_completed'
      readonly at: number
      readonly commitment: KnowledgeCommitment
    }
  | {
      readonly type: 'relationship_recorded' | 'relationship_withdrawn'
      readonly at: number
      readonly relationship: KnowledgeRelationship
    }
  | {
      readonly type: 'entity_merged'
      readonly at: number
      /** The entity merged into this one. */
      readonly absorbed: KnowledgeEntity
    }

/** Everything that happened to one entity, oldest first: facts later replaced are included. */
export interface KnowledgeTimeline {
  readonly entity: KnowledgeEntity
  readonly entries: readonly KnowledgeTimelineEntry[]
}

export interface OpenCommitmentFilter {
  readonly entityId?: string
  readonly direction?: CommitmentDirection
}

export interface RecordedFact {
  readonly entity: KnowledgeEntity
  readonly fact: KnowledgeFact
  readonly entityCreated: boolean
}

export interface RecordedCommitment {
  readonly entity: KnowledgeEntity
  readonly commitment: KnowledgeCommitment
  readonly entityCreated: boolean
}

export interface RecordedRelationship {
  readonly relationship: KnowledgeRelationship
  readonly from: KnowledgeEntity
  readonly to: KnowledgeEntity
}

export interface MergeResult {
  readonly survivor: KnowledgeEntity
  readonly absorbed: KnowledgeEntity
  /** Fields both had with different values; the survivor's value was kept. */
  readonly fieldConflicts: readonly string[]
}

/** One version of a record in the checkpoints, newest first; `record` is absent where it did not exist. */
export interface KnowledgeRecordVersion {
  readonly commit: string
  readonly at: number
  readonly message: string
  readonly record?: unknown
}

/** A vault page whose hand edit conflicts with the store, as it stands. */
export interface KnowledgeVaultConflict {
  readonly path: string
  readonly detectedAt: number
  readonly copy: string
}

/** What one reading of the vault did. */
export interface VaultReconcileReport {
  /** Pages whose hand edits were applied. */
  readonly applied: readonly string[]
  /** Pages found in conflict on this reading (each also reported to `vault.onError`). */
  readonly conflicts: readonly string[]
}

/** The durable knowledge store: reads are synchronous over the loaded state, writes are saved in order. */
export interface KnowledgeStore {
  /** The entities that stand on their own (an entity merged into another is left out). */
  entities(): KnowledgeEntity[]
  /** The entity with id `id`, merged or not. */
  entity(id: string): KnowledgeEntity | undefined
  /** Standing entities whose name or an alias equals `query` (ignoring case and accents), then those that contain it. */
  findEntities(query: string, kind?: KnowledgeEntityKind): KnowledgeEntity[]
  /** Throws {@link KnowledgeNotFoundError} for an unknown id; a merged id answers for its survivor. */
  profile(entityId: string): EntityProfile
  /** Open commitments, those with a due date first (earliest first), then by when they were recorded. */
  openCommitments(filter?: OpenCommitmentFilter): KnowledgeCommitment[]
  /** The relationships not withdrawn, of one entity (and those merged into it) when `entityId` is given. */
  connections(entityId: string): KnowledgeConnection[]
  /** The pins, oldest first. */
  pins(): KnowledgePin[]
  /** The whole state as loaded, for an index or a view. Read only. */
  snapshot(): KnowledgeState
  /** The vocabulary the store types its records with. */
  ontology(): KnowledgeOntology
  /** The page of `entity` relative to the vault directory, under the store's ontology. */
  vaultPath(entity: KnowledgeEntity): string
  /** The vault pages whose hand edit conflicts with the store. */
  conflicts(): KnowledgeVaultConflict[]
  /** Records the ontology no longer declares the type of, one line each. */
  diagnostics(): string[]
  /**
   * Record a fact about the entity `input.entity` names, creating the entity when no entity has the
   * name. Rejects with {@link KnowledgeConflictError} when the name answers to several entities or
   * `supersedes` names a fact already replaced or about another entity.
   */
  recordFact(input: RecordFactInput): Promise<RecordedFact>
  recordCommitment(input: RecordCommitmentInput): Promise<RecordedCommitment>
  /** Mark an open commitment done. Rejects with {@link KnowledgeNotFoundError} or, when it is already done, {@link KnowledgeConflictError}. */
  completeCommitment(id: string, options?: { readonly note?: string }): Promise<KnowledgeCommitment>
  /** Record a typed edge between two entities; the ontology decides which labels and endpoint types are allowed. */
  recordRelationship(input: RecordRelationshipInput): Promise<RecordedRelationship>
  /** Withdraw a fact or a relationship: it stays in the file, marked, and leaves every answer. */
  withdraw(id: string, reason: string): Promise<KnowledgeFact | KnowledgeRelationship>
  /** Merge two standing entities of the same type into one. */
  merge(input: MergeInput): Promise<MergeResult>
  /** Undo the merge of `absorbedId`, taking back the aliases and fields it gave the survivor. */
  unmerge(
    absorbedId: string,
    reason: string,
  ): Promise<{ restored: KnowledgeEntity; survivor: KnowledgeEntity }>
  /** Approve a summary for automatic recall. Only an owner may do this; the caller checks who asks. */
  pin(input: PinInput): Promise<KnowledgePin>
  unpin(id: string): Promise<KnowledgePin>
  /**
   * The entity's facts (current, replaced and withdrawn), commitments, connections and merges as
   * dated events, oldest first. Throws {@link KnowledgeNotFoundError} for an unknown id.
   */
  timeline(entityId: string): KnowledgeTimeline
  /**
   * The versions of the record `id` in the checkpoints, newest first, reading at most `limit`
   * checkpoints (default 50). Rejects with {@link KnowledgeInputError} without checkpoints.
   */
  history(id: string, limit?: number): Promise<KnowledgeRecordVersion[]>
  /**
   * Put the file back as it was at `commit` of the store's checkpoints, and commit that as a new
   * checkpoint, so the restore itself can be undone. Rejects with {@link KnowledgeInputError} when
   * the store was opened without checkpoints, `KnowledgeCheckpointError` for an unknown commit and
   * `KnowledgeStoreError` when that version cannot be read as knowledge (nothing is changed then).
   */
  restore(commit: string): Promise<KnowledgeCheckpoint | undefined>
  /**
   * Read the hand edits of the vault into the store now (every change does this first). Cheap when
   * no page changed since the last reading. Without a vault it does nothing.
   */
  reconcileVault(): Promise<VaultReconcileReport>
}

export interface CreateKnowledgeStoreOptions {
  /** The clock. Default `Date.now`. */
  readonly now?: () => number
  /**
   * Commit the file to its checkpoint history after every change. A commit that fails never
   * undoes the change it follows: the error goes to `onError`, and the next change commits both.
   */
  readonly checkpoints?: {
    readonly history: KnowledgeCheckpoints
    readonly onError: (error: unknown) => void
  }
  /**
   * Write the store as Markdown pages, one per entity, under `vault/` beside the file after every
   * change and restore (see `knowledge-vault.ts`), and read hand edits of those pages back before
   * every change (see `knowledge-vault-reconcile.ts`); with `checkpoints`, the pages are committed
   * with the file. A page write that fails never undoes the change; a page whose hand edit
   * conflicts with the store is reported as a `KnowledgeVaultConflictError`. Both go to `onError`.
   */
  readonly vault?: {
    readonly onError: (error: unknown) => void
  }
  /**
   * Hold a lock file beside the store (`<file>.lock`) during every change, so two processes on one
   * store never interleave their writes. Default true.
   */
  readonly lock?: boolean
}

interface MutableState {
  entities: Map<string, KnowledgeEntity>
  facts: Map<string, KnowledgeFact>
  commitments: Map<string, KnowledgeCommitment>
  relationships: Map<string, KnowledgeRelationship>
  pins: Map<string, KnowledgePin>
  projection: Map<string, ProjectedPage>
}

const MAX_TEXT_CHARS = 4_000
const MAX_PIN_SUMMARY_CHARS = 500
const MAX_PIN_TRIGGERS = 20
const MAX_TRIGGER_CHARS = 100
const DEFAULT_HISTORY_LIMIT = 50

/**
 * Open the store at `filePath`, reading it and its ontology synchronously so a host can refuse its
 * start on a bad file before it installs anything. An absent file is an empty store; a bad one
 * raises `KnowledgeStoreError`, a bad ontology `KnowledgeOntologyError`. Every change writes a
 * temporary file with mode 0600 beside it and renames it over the file, changes run one after
 * another and, across processes, under a lock file, so the file is always whole.
 */
export function createKnowledgeStore(
  filePath: string,
  options: CreateKnowledgeStoreOptions = {},
): KnowledgeStore {
  const now = options.now ?? Date.now
  const checkpoints = options.checkpoints
  const vault = options.vault
  const directory = dirname(filePath)
  const vaultRoot = join(directory, KNOWLEDGE_VAULT_DIRECTORY)
  const ontologyFile = join(vaultRoot, KNOWLEDGE_ONTOLOGY_FILE)
  const lock = options.lock ?? true
  let state: KnowledgeState = loadKnowledge(filePath)
  let seen = identityOf(filePath)
  let ontology = loadKnowledgeOntology(ontologyFile)
  let ontologySeen = identityOf(ontologyFile)
  let vaultSeen: string | undefined

  // Another process (a CLI restore, a hand edit) may have replaced the file: every read and every
  // change first reloads it when its identity moved, so nothing is built on a stale copy.
  const current = (): KnowledgeState => {
    const identity = identityOf(filePath)
    if (identity !== seen) {
      state = loadKnowledge(filePath)
      seen = identity
    }
    return state
  }
  const vocabulary = (): KnowledgeOntology => {
    const identity = identityOf(ontologyFile)
    if (identity !== ontologySeen) {
      ontology = loadKnowledgeOntology(ontologyFile)
      ontologySeen = identity
    }
    return ontology
  }

  const checkpoint = async (message: string): Promise<KnowledgeCheckpoint | undefined> => {
    if (checkpoints === undefined) return undefined
    try {
      return await checkpoints.history.commit(message)
    } catch (error) {
      checkpoints.onError(error)
      return undefined
    }
  }

  /** Apply the hand edits of the vault to `next`; what was applied and what conflicts. */
  const readEdits = async (
    next: MutableState,
    terms: KnowledgeOntology,
  ): Promise<{ applied: string[]; conflicts: KnowledgeVaultConflictError[]; changed: boolean }> => {
    const none = { applied: [], conflicts: [], changed: false }
    if (vault === undefined) return none
    let reading
    try {
      reading = await readVaultEdits(directory, next, renderKnowledgeVault(next, terms))
    } catch (error) {
      vault.onError(error)
      return none
    }
    const applied: string[] = []
    const conflicts: KnowledgeVaultConflictError[] = []
    let changed = false
    const at = now()
    const flag = async (
      path: string,
      items: readonly KnowledgeVaultConflictItem[],
      text: string,
    ): Promise<void> => {
      const copy = await copyConflict(vaultRoot, path, text, at)
      const held = next.projection.get(path)
      if (held !== undefined) {
        next.projection.set(path, {
          ...held,
          conflict: { detectedAt: at, pageHash: hashText(text), copy },
        })
      }
      conflicts.push(new KnowledgeVaultConflictError(path, items, copy))
      changed = true
    }
    for (const page of reading.pages) {
      if (page.status === 'resolved') {
        const held = next.projection.get(page.path)
        if (held?.conflict !== undefined) {
          const { conflict: _resolved, ...rest } = held
          next.projection.set(page.path, rest)
          changed = true
        }
      } else if (page.status === 'conflict') {
        if (!page.known) await flag(page.path, page.items, page.text)
      } else if (page.operations.length > 0) {
        const scratch = copyOf(next)
        try {
          for (const operation of page.operations)
            applyOperation(scratch, operation, page.path, at, terms)
        } catch (error) {
          if (!(error instanceof KnowledgeError)) throw error
          const text = (await readPageText(vaultRoot, page.path)) ?? ''
          await flag(page.path, [{ id: 'page', reason: error.message }], text)
          continue
        }
        Object.assign(next, scratch)
        applied.push(page.path)
        changed = true
      }
    }
    for (const stray of reading.strays) {
      await flag(
        stray.path,
        [
          {
            id: 'page',
            reason:
              'no entity of the store has this page; new entities are recorded through the assistant',
          },
        ],
        stray.text,
      )
    }
    return { applied, conflicts, changed }
  }

  /**
   * One change: under the lock, reload, read the vault's hand edits, apply `mutation`, then save the
   * file, write the vault and commit. `describe` names the change for its checkpoint; `undefined`
   * says the mutation changed nothing (only hand edits, if any, are then saved).
   */
  let chain: Promise<unknown> = Promise.resolve()
  const transact = <T>(
    mutation: (next: MutableState, terms: KnowledgeOntology) => T,
    describe: (result: T) => string | undefined,
  ): Promise<{ result: T; conflicts: string[]; applied: string[] }> => {
    const done = chain.then(() =>
      locked(async () => {
        const terms = vocabulary()
        const next = copyOf(current())
        const edits = await readEdits(next, terms)
        const result = mutation(next, terms)
        const message = describe(result)
        const conflicts = edits.conflicts.map((c) => c.path)
        if (message === undefined && !edits.changed)
          return { result, conflicts, applied: edits.applied }
        const pages = renderKnowledgeVault(next, terms)
        const skip = new Set(
          [...next.projection]
            .filter(([, page]) => page.conflict !== undefined)
            .map(([path]) => path),
        )
        const before = next.projection
        // Only a store that writes the vault records what it wrote: another writer of the same file
        // leaves the projection as the vault's writer left it, so its edits are told apart from the owner's.
        if (vault !== undefined) next.projection = projectionOf(pages, next.projection, skip)
        await saveKnowledge(filePath, next)
        state = next
        seen = identityOf(filePath)
        await writeVaultOf(pages, skip, before)
        for (const conflict of edits.conflicts) vault?.onError(conflict)
        const note = edits.applied.length === 0 ? [] : [`vault edit: ${edits.applied.join(', ')}`]
        await checkpoint(
          [...(message === undefined ? [] : [message]), ...note].join('; ') || 'vault conflict',
        )
        return { result, conflicts, applied: edits.applied }
      }),
    )
    chain = done.catch(() => undefined)
    return done
  }
  const serialized = async <T>(
    mutation: (next: MutableState, terms: KnowledgeOntology) => T,
    describe: (result: T) => string,
  ): Promise<T> => (await transact(mutation, describe)).result

  const locked = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!lock) return work()
    await mkdir(directory, { recursive: true, mode: 0o700 })
    return withFileLock(filePath, work)
  }

  /**
   * Write the pages; when that fails part way, the projection is put back, page by page, to what is
   * on disk (the new hashes for a page written, the old ones for a page not), and saved, so a page
   * the store failed to write is never read as the owner's edit.
   */
  const writeVaultOf = async (
    pages: ReadonlyMap<string, RenderedPage>,
    skip: ReadonlySet<string>,
    before: ReadonlyMap<string, ProjectedPage>,
  ): Promise<void> => {
    if (vault === undefined) return
    try {
      await writeKnowledgeVault(directory, pages, skip)
      vaultSeen = await vaultStamp(vaultRoot, state)
    } catch (error) {
      vault.onError(error)
      const projection = new Map<string, ProjectedPage>()
      for (const [path, page] of state.projection) {
        const text = await readIfPresent(join(vaultRoot, path)).catch(() => undefined)
        const previous = before.get(path)
        if (text !== undefined && hashText(text) === page.pageHash) projection.set(path, page)
        else if (previous !== undefined) projection.set(path, previous)
      }
      state = { ...state, projection }
      await saveKnowledge(filePath, state)
      seen = identityOf(filePath)
    }
  }

  return {
    entities: () => [...current().entities.values()].filter((e) => e.mergedInto === undefined),
    entity: (id) => current().entities.get(id),
    findEntities: (query, kind) =>
      findEntities(current(), query, kind === undefined ? undefined : typeName(vocabulary(), kind)),
    profile: (entityId) => profileOf(current(), entityId),
    openCommitments: (filter = {}) => openCommitments(current(), filter),
    connections: (entityId) => connectionsOf(current(), entityId),
    pins: () => [...current().pins.values()],
    snapshot: () => current(),
    ontology: () => vocabulary(),
    vaultPath: (entity) => vaultPathIn(vocabulary(), entity),
    conflicts: () =>
      [...current().projection].flatMap(([path, page]) =>
        page.conflict === undefined
          ? []
          : [{ path, detectedAt: page.conflict.detectedAt, copy: page.conflict.copy }],
      ),
    diagnostics: () => diagnosticsOf(current(), vocabulary()),
    timeline: (entityId) => timelineOf(current(), entityId),
    history: async (id, limit = DEFAULT_HISTORY_LIMIT) => {
      if (checkpoints === undefined) {
        throw new KnowledgeInputError(
          'this knowledge store keeps no checkpoints to read history from',
        )
      }
      return historyOf(checkpoints.history, id, limit, filePath)
    },
    reconcileVault: async () => {
      if (vault === undefined) return { applied: [], conflicts: [] }
      let stamp: string
      try {
        stamp = await vaultStamp(vaultRoot, current())
      } catch (error) {
        vault.onError(error)
        return { applied: [], conflicts: [] }
      }
      if (stamp === vaultSeen) return { applied: [], conflicts: [] }
      const done = await transact(
        () => undefined,
        () => undefined,
      )
      // The stamp after the reading: pages it rewrote, or none when nothing changed.
      vaultSeen = await vaultStamp(vaultRoot, current())
      return { applied: done.applied, conflicts: done.conflicts }
    },
    restore: async (commit) => {
      if (checkpoints === undefined) {
        throw new KnowledgeInputError('this knowledge store keeps no checkpoints to restore from')
      }
      const text = await checkpoints.history.read(commit)
      const restored = parseKnowledge(text, `${filePath} at ${commit}`)
      // Hand edits made before the restore are read (and committed) first, so the restore can be undone to them.
      await transact(
        () => undefined,
        () => undefined,
      )
      const done = chain.then(() =>
        locked(async () => {
          const terms = vocabulary()
          const next = copyOf(restored)
          const pages = renderKnowledgeVault(next, terms)
          const before = current().projection
          next.projection =
            vault === undefined ? new Map(before) : projectionOf(pages, new Map(), new Set())
          await saveKnowledge(filePath, next)
          state = next
          seen = identityOf(filePath)
          await writeVaultOf(pages, new Set(), before)
          return checkpoint(`restore ${commit}`)
        }),
      )
      chain = done.catch(() => undefined)
      return done
    },
    recordFact: async (input) => {
      const statement = requireText('statement', input.statement)
      const source = checkSource(input.source)
      const claimKind = input.claimKind ?? 'fact'
      checkOneOf('claimKind', KNOWLEDGE_CLAIM_KINDS, claimKind)
      const assertionOrigin = input.assertionOrigin ?? 'source'
      checkOneOf('assertionOrigin', KNOWLEDGE_ASSERTION_ORIGINS, assertionOrigin)
      const heldBy = input.heldBy === undefined ? undefined : requireText('heldBy', input.heldBy)
      if (claimKind === 'belief' && heldBy === undefined) {
        throw new KnowledgeInputError(
          "a belief needs heldBy: who holds it (owner for the owner's own view)",
        )
      }
      if (claimKind !== 'belief' && heldBy !== undefined) {
        throw new KnowledgeInputError(`heldBy is for beliefs only, not for a ${claimKind}`)
      }
      return serialized(
        (next, terms) =>
          recordFactIn(
            next,
            terms,
            {
              entity: input.entity,
              statement,
              claimKind,
              assertionOrigin,
              ...(heldBy === undefined ? {} : { heldBy }),
              source,
              ...(input.supersedes === undefined ? {} : { supersedes: input.supersedes }),
            },
            now(),
          ),
        (r) =>
          `record ${r.fact.id} about ${r.entity.name}` +
          (input.supersedes === undefined ? '' : `, replacing ${input.supersedes}`),
      )
    },
    recordCommitment: async (input) => {
      const description = requireText('description', input.description)
      const source = checkSource(input.source)
      checkOneOf('direction', COMMITMENT_DIRECTIONS, input.direction)
      if (input.dueDate !== undefined) checkDueDate(input.dueDate)
      return serialized(
        (next, terms) => {
          const at = now()
          const { entity, created } = resolveEntity(next, terms, input.entity, at)
          const commitment: KnowledgeCommitment = {
            id: newId('commitment', next.commitments),
            entityId: entity.id,
            direction: input.direction,
            description,
            ...(input.dueDate === undefined ? {} : { dueDate: input.dueDate }),
            status: 'open',
            source,
            recordedAt: at,
          }
          next.commitments.set(commitment.id, commitment)
          return { entity, commitment, entityCreated: created }
        },
        (r) => `record ${r.commitment.id} with ${r.entity.name}`,
      )
    },
    completeCommitment: async (id, completion = {}) => {
      const note = completion.note === undefined ? undefined : requireText('note', completion.note)
      return serialized(
        (next) => {
          const held = next.commitments.get(id)
          if (held === undefined) throw new KnowledgeNotFoundError('commitment', id)
          if (held.status === 'done')
            throw new KnowledgeConflictError(`commitment ${id} is already done`)
          const done: KnowledgeCommitment = {
            ...held,
            status: 'done',
            completedAt: now(),
            ...(note === undefined ? {} : { completionNote: note }),
          }
          next.commitments.set(id, done)
          return done
        },
        (done) => `complete ${done.id}`,
      )
    },
    recordRelationship: async (input) => {
      const source = checkSource(input.source)
      const label = requireText('label', input.label)
      return serialized(
        (next, terms) => recordRelationshipIn(next, terms, { ...input, label, source }, now()),
        (r) => `record ${r.relationship.id}: ${r.from.name} ${r.relationship.label} ${r.to.name}`,
      )
    },
    withdraw: async (id, reason) => {
      const why = requireText('reason', reason)
      return serialized(
        (next) => withdrawIn(next, id, why, now()),
        (record) => `withdraw ${record.id}: ${why}`,
      )
    },
    merge: async (input) => {
      const reason = requireText('reason', input.reason)
      return serialized(
        (next) => mergeIn(next, { ...input, reason }, now()),
        (r) => `merge ${r.absorbed.id} into ${r.survivor.id}: ${reason}`,
      )
    },
    unmerge: async (absorbedId, reason) => {
      const why = requireText('reason', reason)
      return serialized(
        (next) => unmergeIn(next, absorbedId, now()),
        (r) => `unmerge ${r.restored.id} from ${r.survivor.id}: ${why}`,
      )
    },
    pin: async (input) => {
      const summary = requireText('summary', input.summary, MAX_PIN_SUMMARY_CHARS)
      const triggers = checkTriggers(input.triggers)
      return serialized(
        (next) => {
          if (input.entityId !== undefined) {
            const entity = survivorOf(next, input.entityId)
            if (entity === undefined) throw new KnowledgeNotFoundError('entity', input.entityId)
          }
          const pin: KnowledgePin = {
            id: newId('pin', next.pins),
            summary,
            triggers,
            ...(input.entityId === undefined
              ? {}
              : { entityId: survivorOf(next, input.entityId)?.id ?? input.entityId }),
            createdAt: now(),
          }
          next.pins.set(pin.id, pin)
          return pin
        },
        (pin) => `pin ${pin.id}`,
      )
    },
    unpin: async (id) =>
      serialized(
        (next) => {
          const pin = next.pins.get(id)
          if (pin === undefined) throw new KnowledgeNotFoundError('pin', id)
          next.pins.delete(id)
          return pin
        },
        (pin) => `unpin ${pin.id}`,
      ),
  }
}

/** Apply one hand-edit operation of the page `path` to `next`; a refusal throws a `KnowledgeError`. */
function applyOperation(
  next: MutableState,
  operation: VaultOperation,
  path: string,
  at: number,
  terms: KnowledgeOntology,
): void {
  const source: KnowledgeSource = { kind: 'vault-edit', path, observedAt: at }
  switch (operation.op) {
    case 'correct': {
      const old = next.facts.get(operation.factId)
      if (old === undefined) throw new KnowledgeNotFoundError('fact', operation.factId)
      recordFactIn(
        next,
        terms,
        {
          entity: { id: survivorOf(next, old.entityId)?.id ?? old.entityId },
          statement: requireText('statement', operation.statement),
          claimKind: old.claimKind ?? 'fact',
          assertionOrigin: 'user_belief',
          ...(old.heldBy === undefined ? {} : { heldBy: old.heldBy }),
          source,
          supersedes: old.id,
        },
        at,
      )
      return
    }
    case 'withdraw':
      withdrawIn(next, operation.id, `removed from the vault page ${path} by hand`, at)
      return
    case 'add':
      recordFactIn(
        next,
        terms,
        {
          entity: { id: operation.entityId },
          statement: requireText('statement', operation.statement),
          claimKind: operation.claimKind,
          assertionOrigin: 'user_belief',
          ...(operation.claimKind === 'belief' ? { heldBy: 'owner' } : {}),
          source,
        },
        at,
      )
      return
    case 'update-entity': {
      const entity = next.entities.get(operation.entityId)
      if (entity === undefined) throw new KnowledgeNotFoundError('entity', operation.entityId)
      const name = requireText('name', operation.name)
      const aliases = dedupeNames(
        operation.aliases.map((alias) => requireText('alias', alias)),
      ).filter((alias) => normalizeName(alias) !== normalizeName(name))
      for (const other of next.entities.values()) {
        if (other.id === entity.id || other.mergedInto !== undefined || other.kind !== entity.kind)
          continue
        if (
          namesOf(other).some(
            (n) => n === normalizeName(name) || aliases.some((a) => normalizeName(a) === n),
          )
        ) {
          throw new KnowledgeConflictError(
            `the name or an alias is already ${other.id} (${other.name})`,
          )
        }
      }
      const fields = checkFields(terms, entity.kind, operation.fields, true)
      next.entities.set(entity.id, {
        ...entity,
        name,
        aliases,
        ...(Object.keys(fields).length === 0 ? {} : { fields }),
        ...(Object.keys(fields).length === 0 && entity.fields !== undefined ? { fields: {} } : {}),
        updatedAt: at,
      })
      return
    }
  }
}

function recordFactIn(
  next: MutableState,
  terms: KnowledgeOntology,
  input: RecordFactInput & {
    readonly claimKind: KnowledgeClaimKind
    readonly assertionOrigin: KnowledgeAssertionOrigin
  },
  at: number,
): RecordedFact {
  const { entity, created } = resolveEntity(next, terms, input.entity, at)
  const fact: KnowledgeFact = {
    id: newId('fact', next.facts),
    entityId: entity.id,
    statement: input.statement,
    claimKind: input.claimKind,
    ...(input.assertionOrigin === 'source' ? {} : { assertionOrigin: input.assertionOrigin }),
    ...(input.heldBy === undefined ? {} : { heldBy: input.heldBy }),
    source: input.source,
    recordedAt: at,
  }
  if (input.supersedes !== undefined) {
    const old = replaceableFact(next, input.supersedes, entity)
    next.facts.set(old.id, { ...old, supersededBy: fact.id, supersededAt: at })
  }
  next.facts.set(fact.id, fact)
  return { entity, fact, entityCreated: created }
}

function recordRelationshipIn(
  next: MutableState,
  terms: KnowledgeOntology,
  input: RecordRelationshipInput,
  at: number,
): RecordedRelationship {
  const definition = terms.relationships.get(input.label)
  if (definition === undefined) {
    throw new KnowledgeInputError(
      `label must be a relationship the ontology declares (${[...terms.relationships.keys()].join(', ')}), got ${JSON.stringify(input.label)}`,
    )
  }
  const from = resolveEntity(next, terms, input.from, at).entity
  const to = resolveEntity(next, terms, input.to, at).entity
  if (from.id === to.id)
    throw new KnowledgeInputError('a relationship needs two different entities')
  if (definition.fromTypes.length > 0 && !definition.fromTypes.includes(from.kind)) {
    throw new KnowledgeInputError(
      `${input.label} starts at ${definition.fromTypes.join(' or ')}, not at the ${from.kind} ${from.name}`,
    )
  }
  if (definition.toTypes.length > 0 && !definition.toTypes.includes(to.kind)) {
    throw new KnowledgeInputError(
      `${input.label} ends at ${definition.toTypes.join(' or ')}, not at the ${to.kind} ${to.name}`,
    )
  }
  for (const edge of next.relationships.values()) {
    if (
      edge.withdrawnAt === undefined &&
      edge.label === input.label &&
      survivorOf(next, edge.fromId)?.id === from.id &&
      survivorOf(next, edge.toId)?.id === to.id
    ) {
      throw new KnowledgeConflictError(
        `${from.name} ${input.label} ${to.name} is already recorded as ${edge.id}`,
      )
    }
  }
  const relationship: KnowledgeRelationship = {
    id: newId('relationship', next.relationships),
    fromId: from.id,
    toId: to.id,
    label: input.label,
    source: input.source,
    recordedAt: at,
  }
  next.relationships.set(relationship.id, relationship)
  return { relationship, from, to }
}

function withdrawIn(
  next: MutableState,
  id: string,
  reason: string,
  at: number,
): KnowledgeFact | KnowledgeRelationship {
  const fact = next.facts.get(id)
  if (fact !== undefined) {
    if (fact.withdrawnAt !== undefined)
      throw new KnowledgeConflictError(`${id} is already withdrawn`)
    const withdrawn = { ...fact, withdrawnAt: at, withdrawReason: reason }
    next.facts.set(id, withdrawn)
    return withdrawn
  }
  const edge = next.relationships.get(id)
  if (edge !== undefined) {
    if (edge.withdrawnAt !== undefined)
      throw new KnowledgeConflictError(`${id} is already withdrawn`)
    const withdrawn = { ...edge, withdrawnAt: at, withdrawReason: reason }
    next.relationships.set(id, withdrawn)
    return withdrawn
  }
  throw new KnowledgeNotFoundError('record', id)
}

function mergeIn(next: MutableState, input: MergeInput, at: number): MergeResult {
  const survivor = standing(next, input.survivorId)
  const absorbed = standing(next, input.absorbedId)
  if (survivor.id === absorbed.id)
    throw new KnowledgeInputError('an entity cannot be merged into itself')
  if (survivor.kind !== absorbed.kind) {
    throw new KnowledgeConflictError(
      `${survivor.name} is a ${survivor.kind} and ${absorbed.name} a ${absorbed.kind}; only entities of one type merge`,
    )
  }
  const known = new Set(namesOf(survivor))
  const addedAliases = dedupeNames(
    [absorbed.name, ...absorbed.aliases].filter((n) => !known.has(normalizeName(n))),
  )
  const survivorFields = survivor.fields ?? {}
  const addedFields: string[] = []
  const fieldConflicts: string[] = []
  const fields: Record<string, KnowledgeFieldValue> = { ...survivorFields }
  for (const [key, value] of Object.entries(absorbed.fields ?? {})) {
    if (!(key in survivorFields)) {
      fields[key] = value
      addedFields.push(key)
    } else if (JSON.stringify(survivorFields[key]) !== JSON.stringify(value)) {
      fieldConflicts.push(key)
    }
  }
  const updated: KnowledgeEntity = {
    ...survivor,
    aliases: [...survivor.aliases, ...addedAliases],
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
    updatedAt: at,
  }
  const merged: KnowledgeEntity = {
    ...absorbed,
    mergedInto: survivor.id,
    mergedAt: at,
    mergeReason: input.reason,
    mergeAdded: { aliases: addedAliases, fields: addedFields },
    updatedAt: at,
  }
  next.entities.set(survivor.id, updated)
  next.entities.set(absorbed.id, merged)
  return { survivor: updated, absorbed: merged, fieldConflicts }
}

function unmergeIn(
  next: MutableState,
  absorbedId: string,
  at: number,
): { restored: KnowledgeEntity; survivor: KnowledgeEntity } {
  const absorbed = next.entities.get(absorbedId)
  if (absorbed === undefined) throw new KnowledgeNotFoundError('entity', absorbedId)
  if (absorbed.mergedInto === undefined)
    throw new KnowledgeConflictError(`${absorbedId} is not merged`)
  const survivor = next.entities.get(absorbed.mergedInto)
  if (survivor === undefined || survivor.mergedInto !== undefined) {
    throw new KnowledgeConflictError(`${absorbed.mergedInto} was merged further; unmerge it first`)
  }
  const added = absorbed.mergeAdded ?? { aliases: [], fields: [] }
  const removedAliases = new Set(added.aliases.map(normalizeName))
  // A field the merge added goes, unless it was changed since.
  const fields: Record<string, KnowledgeFieldValue> = Object.fromEntries(
    Object.entries(survivor.fields ?? {}).filter(
      ([key, value]) =>
        !added.fields.includes(key) ||
        JSON.stringify(value) !== JSON.stringify(absorbed.fields?.[key]),
    ),
  )
  const restoredSurvivor: KnowledgeEntity = {
    ...survivor,
    aliases: survivor.aliases.filter((alias) => !removedAliases.has(normalizeName(alias))),
    ...(survivor.fields === undefined ? {} : { fields }),
    updatedAt: at,
  }
  const {
    mergedInto: _into,
    mergedAt: _at,
    mergeReason: _reason,
    mergeAdded: _added,
    ...rest
  } = absorbed
  const restored: KnowledgeEntity = { ...rest, updatedAt: at }
  next.entities.set(survivor.id, restoredSurvivor)
  next.entities.set(restored.id, restored)
  return { restored, survivor: restoredSurvivor }
}

/** The entity `id`, standing on its own; a merged or unknown id is refused. */
function standing(next: MutableState, id: string): KnowledgeEntity {
  const entity = next.entities.get(id)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', id)
  if (entity.mergedInto !== undefined) {
    throw new KnowledgeConflictError(
      `${id} was merged into ${survivorOf(next, id)?.id ?? entity.mergedInto}; use that id`,
    )
  }
  return entity
}

function copyOf(state: KnowledgeState): MutableState {
  return {
    entities: new Map(state.entities),
    facts: new Map(state.facts),
    commitments: new Map(state.commitments),
    relationships: new Map(state.relationships),
    pins: new Map(state.pins),
    projection: new Map(state.projection),
  }
}

/** The file's inode, size and modification time, or `absent`: what tells that the file was replaced. */
function identityOf(filePath: string): string {
  try {
    const held = statSync(filePath)
    return `${String(held.ino)}:${String(held.size)}:${String(held.mtimeMs)}`
  } catch (error) {
    // ENOTDIR: something that is not a directory stands on the way, so the file is absent too.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'absent'
    throw error
  }
}

/** What tells that a page of the vault changed: each page's size and modification time, and the listing. */
async function vaultStamp(root: string, held: KnowledgeState): Promise<string> {
  const paths = new Set([...held.projection.keys(), ...(await listVaultPages(root))])
  const parts: string[] = []
  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    try {
      const page = await stat(join(root, path))
      parts.push(`${path}:${String(page.size)}:${String(page.mtimeMs)}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      parts.push(`${path}:absent`)
    }
  }
  return parts.join('\n')
}

async function readPageText(root: string, path: string): Promise<string | undefined> {
  return readIfPresent(join(root, path))
}

/** Keep `text` under `vault/.conflicts/`, named after the page and the time; the copy's path, relative to the vault. */
async function copyConflict(root: string, path: string, text: string, at: number): Promise<string> {
  const stamp = new Date(at).toISOString().replace(/[:.]/g, '-')
  const copy = `${KNOWLEDGE_CONFLICTS_DIRECTORY}/${path.replace(/\//g, '__').replace(/\.md$/, '')}-${stamp}.md`
  await mkdir(join(root, KNOWLEDGE_CONFLICTS_DIRECTORY), { recursive: true, mode: 0o700 })
  await writeFile(join(root, copy), text, { encoding: 'utf8', mode: 0o600 })
  return copy
}

async function historyOf(
  history: KnowledgeCheckpoints,
  id: string,
  limit: number,
  filePath: string,
): Promise<KnowledgeRecordVersion[]> {
  const listed = await history.list(limit)
  const versions: KnowledgeRecordVersion[] = []
  let previous: string | undefined
  // Oldest first, so each version is kept where the record changed.
  for (const checkpoint of [...listed].reverse()) {
    const held = parseKnowledge(
      await history.read(checkpoint.commit),
      `${filePath} at ${checkpoint.commit}`,
    )
    const record =
      held.entities.get(id) ??
      held.facts.get(id) ??
      held.commitments.get(id) ??
      held.relationships.get(id) ??
      held.pins.get(id)
    const text = record === undefined ? 'absent' : JSON.stringify(record)
    if (text !== previous) {
      versions.push({
        commit: checkpoint.commit,
        at: checkpoint.at,
        message: checkpoint.message,
        ...(record === undefined ? {} : { record }),
      })
    }
    previous = text
  }
  if (!versions.some((version) => version.record !== undefined))
    throw new KnowledgeNotFoundError('record', id)
  return versions.reverse()
}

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

function timelineOf(state: KnowledgeState, entityId: string): KnowledgeTimeline {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const owned = (id: string): boolean => survivorOf(state, id)?.id === entity.id
  const entries: KnowledgeTimelineEntry[] = [
    { type: 'entity_created', at: entity.createdAt, entity },
  ]
  for (const other of state.entities.values()) {
    if (other.mergedInto !== undefined && owned(other.id)) {
      entries.push({
        type: 'entity_merged',
        at: other.mergedAt ?? other.updatedAt,
        absorbed: other,
      })
    }
  }
  for (const fact of state.facts.values()) {
    if (!owned(fact.entityId)) continue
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
    if (!owned(commitment.entityId)) continue
    entries.push({ type: 'commitment_recorded', at: commitment.recordedAt, commitment })
    if (commitment.completedAt !== undefined) {
      entries.push({ type: 'commitment_completed', at: commitment.completedAt, commitment })
    }
  }
  for (const relationship of state.relationships.values()) {
    if (!owned(relationship.fromId) && !owned(relationship.toId)) continue
    entries.push({ type: 'relationship_recorded', at: relationship.recordedAt, relationship })
    if (relationship.withdrawnAt !== undefined) {
      entries.push({ type: 'relationship_withdrawn', at: relationship.withdrawnAt, relationship })
    }
  }
  // Stable: records made at the same moment keep the order they were stored in.
  entries.sort((a, b) => a.at - b.at || TIMELINE_ORDER[a.type] - TIMELINE_ORDER[b.type])
  return { entity, entries }
}

/** Lowercase, accents removed, one space between words: how names are compared. */
function normalizeName(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function namesOf(entity: KnowledgeEntity): string[] {
  return [entity.name, ...entity.aliases].map(normalizeName)
}

/** The canonical type name `kind` stands for, or {@link KnowledgeInputError}. */
function typeName(terms: KnowledgeOntology, kind: string): string {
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

function profileOf(state: KnowledgeState, entityId: string): EntityProfile {
  const entity = survivorOf(state, entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const facts = [...state.facts.values()].filter(
    (f) => survivorOf(state, f.entityId)?.id === entity.id && isCurrentFact(f),
  )
  return { entity, facts, openCommitments: openCommitments(state, { entityId: entity.id }) }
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

/** The current fact `id` about `entity`, which a new fact may replace. */
function replaceableFact(next: MutableState, id: string, entity: KnowledgeEntity): KnowledgeFact {
  const old = next.facts.get(id)
  if (old === undefined) throw new KnowledgeNotFoundError('fact', id)
  if (survivorOf(next, old.entityId)?.id !== entity.id) {
    throw new KnowledgeConflictError(`fact ${old.id} is about another entity than ${entity.name}`)
  }
  if (old.supersededBy !== undefined) {
    throw new KnowledgeConflictError(`fact ${old.id} was already replaced by ${old.supersededBy}`)
  }
  if (old.withdrawnAt !== undefined) {
    throw new KnowledgeConflictError(`fact ${old.id} was withdrawn; record a new fact instead`)
  }
  return old
}

/** The entity `ref` names: by id, by an exact name or alias of the same type, or a new one. */
function resolveEntity(
  next: MutableState,
  terms: KnowledgeOntology,
  ref: EntityRef,
  at: number,
): { entity: KnowledgeEntity; created: boolean } {
  if ('id' in ref) return { entity: standing(next, ref.id), created: false }
  const name = requireText('entity name', ref.name)
  const aliases = (ref.aliases ?? []).map((alias) => requireText('alias', alias))
  const kind = ref.kind === undefined ? undefined : typeName(terms, ref.kind)
  const wanted = normalizeName(name)
  const matches = [...next.entities.values()].filter(
    (e) =>
      e.mergedInto === undefined &&
      (kind === undefined || e.kind === kind) &&
      namesOf(e).includes(wanted),
  )
  if (matches.length > 1) {
    const listed = matches.map((e) => `${e.id} (${e.kind} ${e.name})`).join(', ')
    throw new KnowledgeConflictError(
      `${JSON.stringify(name)} names ${String(matches.length)} entities: ${listed}; give the kind`,
    )
  }
  const held = matches.at(0)
  if (held !== undefined) {
    const withNames = withAliases(next, held, aliases, at)
    if (ref.fields === undefined) return { entity: withNames, created: false }
    const fields = {
      ...(withNames.fields ?? {}),
      ...checkFields(terms, withNames.kind, ref.fields, false),
    }
    const updated = { ...withNames, fields, updatedAt: at }
    next.entities.set(updated.id, updated)
    return { entity: updated, created: false }
  }
  const type = kind ?? 'other'
  const fields = checkFields(terms, type, ref.fields ?? {}, true)
  const entity: KnowledgeEntity = {
    id: newId('entity', next.entities),
    kind: type,
    name,
    aliases: dedupeNames(aliases.filter((alias) => normalizeName(alias) !== wanted)),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
    createdAt: at,
    updatedAt: at,
  }
  next.entities.set(entity.id, entity)
  return { entity, created: true }
}

/**
 * `fields` checked against the type's declared fields: every key declared and of its type, and,
 * when `complete` (a new entity, or the whole set from a page), every required field present.
 */
function checkFields(
  terms: KnowledgeOntology,
  kind: string,
  fields: Readonly<Record<string, KnowledgeFieldValue>>,
  complete: boolean,
): Record<string, KnowledgeFieldValue> {
  const definition = terms.entityTypes.get(kind)
  const declared = definition?.fields ?? []
  const checked: Record<string, KnowledgeFieldValue> = {}
  for (const [key, value] of Object.entries(fields)) {
    const field = declared.find((f) => f.name === key)
    if (field === undefined) {
      const offered =
        declared.length === 0 ? '' : ` (it has ${declared.map((f) => f.name).join(', ')})`
      throw new KnowledgeInputError(`the type ${kind} has no field ${key}${offered}`)
    }
    const problem = fieldProblem(field, value)
    if (problem !== undefined) throw new KnowledgeInputError(`field ${key} of ${kind} ${problem}`)
    checked[key] = value
  }
  if (complete) {
    for (const field of declared) {
      if (field.required && !(field.name in checked)) {
        throw new KnowledgeInputError(`the type ${kind} requires the field ${field.name}`)
      }
    }
  }
  return checked
}

/** `held` with the aliases it did not have yet; the same entity when it had them all. */
function withAliases(
  next: MutableState,
  held: KnowledgeEntity,
  aliases: readonly string[],
  at: number,
): KnowledgeEntity {
  const known = new Set(namesOf(held))
  const added = dedupeNames(aliases.filter((alias) => !known.has(normalizeName(alias))))
  if (added.length === 0) return held
  const updated = { ...held, aliases: [...held.aliases, ...added], updatedAt: at }
  next.entities.set(held.id, updated)
  return updated
}

function dedupeNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  return names.filter((name) => {
    const key = normalizeName(name)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const ID_PREFIX = {
  entity: 'ent',
  fact: 'fact',
  commitment: 'com',
  relationship: 'rel',
  pin: 'pin',
} as const

function newId(kind: keyof typeof ID_PREFIX, taken: ReadonlyMap<string, unknown>): string {
  for (;;) {
    const id = `${ID_PREFIX[kind]}-${globalThis.crypto.randomUUID().slice(0, 8)}`
    if (!taken.has(id)) return id
  }
}

function requireText(field: string, value: string, max = MAX_TEXT_CHARS): string {
  const text = value.trim()
  if (text.length === 0) throw new KnowledgeInputError(`${field} is empty`)
  if (text.length > max) {
    throw new KnowledgeInputError(
      `${field} is ${String(text.length)} characters; the limit is ${String(max)}`,
    )
  }
  return text
}

/** `value` when it is a non-negative, finite number of epoch milliseconds. */
function requireTime(field: string, value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new KnowledgeInputError(`${field} must be epoch milliseconds, got ${String(value)}`)
  }
  return value
}

function checkTriggers(triggers: readonly string[]): string[] {
  if (triggers.length === 0 || triggers.length > MAX_PIN_TRIGGERS) {
    throw new KnowledgeInputError(
      `a pin needs 1 to ${String(MAX_PIN_TRIGGERS)} triggers, got ${String(triggers.length)}`,
    )
  }
  return dedupeNames(
    triggers.map((trigger) => {
      const text = requireText('trigger', trigger, MAX_TRIGGER_CHARS)
      if (/[\r\n]/.test(text)) throw new KnowledgeInputError('a trigger is one line')
      return text
    }),
  )
}

/** {@link KnowledgeInputError} unless `value` is one of `allowed`. */
function checkOneOf(field: string, allowed: readonly string[], value: string): void {
  if (!allowed.includes(value)) {
    throw new KnowledgeInputError(
      `${field} must be one of ${allowed.join(', ')}, got ${JSON.stringify(value)}`,
    )
  }
}

/** The source with its text fields trimmed, or {@link KnowledgeInputError} for one without its origin. */
function checkSource(source: KnowledgeSource): KnowledgeSource {
  const excerpt =
    source.excerpt === undefined ? {} : { excerpt: requireText('source excerpt', source.excerpt) }
  switch (source.kind) {
    case 'conversation':
      return {
        kind: 'conversation',
        conversationId: requireText('source conversationId', source.conversationId),
        ...excerpt,
      }
    case 'url': {
      const url = requireText('source url', source.url)
      if (!/^https?:\/\//i.test(url)) {
        throw new KnowledgeInputError(`source url must be http(s), got ${JSON.stringify(url)}`)
      }
      const title =
        source.title === undefined ? {} : { title: requireText('source title', source.title) }
      return { kind: 'url', url, ...title, ...excerpt }
    }
    case 'vault-edit':
      return {
        kind: 'vault-edit',
        path: requireText('source path', source.path),
        observedAt: source.observedAt,
        ...excerpt,
      }
    case 'mail':
      return {
        kind: 'mail',
        messageId: requireText('source messageId', source.messageId),
        from: requireText('source from', source.from),
        ...(source.subject === undefined || source.subject.trim() === ''
          ? {}
          : { subject: requireText('source subject', source.subject) }),
        receivedAt: requireTime('source receivedAt', source.receivedAt),
        ...excerpt,
      }
    case 'chat':
      return {
        kind: 'chat',
        platform: requireText('source platform', source.platform),
        channelId: requireText('source channelId', source.channelId),
        messageId: requireText('source messageId', source.messageId),
        author: requireText('source author', source.author),
        postedAt: requireTime('source postedAt', source.postedAt),
        ...excerpt,
      }
    case 'meeting-notes':
      return {
        kind: 'meeting-notes',
        path: requireText('source path', source.path),
        ...(source.title === undefined || source.title.trim() === ''
          ? {}
          : { title: requireText('source title', source.title) }),
        modifiedAt: requireTime('source modifiedAt', source.modifiedAt),
        ...excerpt,
      }
    default:
      throw new KnowledgeInputError(
        `source kind must be conversation, url, vault-edit, mail, chat or meeting-notes, got ${JSON.stringify((source as { kind: unknown }).kind)}`,
      )
  }
}

function checkDueDate(value: string): void {
  const valid =
    DUE_DATE_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  if (!valid) {
    throw new KnowledgeInputError(
      `dueDate must be a calendar date YYYY-MM-DD, got ${JSON.stringify(value)}`,
    )
  }
}
