/**
 * Durable knowledge about the people, organizations and projects an assistant's owner deals with,
 * and the commitments between them, every record carrying where it came from and when. The record
 * types are in `knowledge-types.ts`; the file format in `knowledge-file.ts`.
 */

/* eslint-disable security/detect-non-literal-fs-filename --
   the one path stat'ed here is the store file the caller chose */
import { statSync } from 'node:fs'
import { dirname } from 'node:path'

import type { KnowledgeCheckpoint, KnowledgeCheckpoints } from './knowledge-checkpoints.js'
import {
  DUE_DATE_PATTERN,
  loadKnowledge,
  parseKnowledge,
  saveKnowledge,
  type KnowledgeState,
} from './knowledge-file.js'
import {
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_CLAIM_KINDS,
  KNOWLEDGE_ENTITY_KINDS,
  KnowledgeConflictError,
  KnowledgeInputError,
  KnowledgeNotFoundError,
  type CommitmentDirection,
  type KnowledgeClaimKind,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
  type KnowledgeFact,
  type KnowledgeSource,
} from './knowledge-types.js'
import { writeKnowledgeVault } from './knowledge-vault.js'

/** An entity named by id, or by name (found by name or alias, created when no entity has it). */
export type EntityRef =
  | { readonly id: string }
  | {
      readonly name: string
      readonly kind?: KnowledgeEntityKind
      readonly aliases?: readonly string[]
    }

export interface RecordFactInput {
  readonly entity: EntityRef
  readonly statement: string
  /** What kind of claim the statement is. Default `fact`. */
  readonly claimKind?: KnowledgeClaimKind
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

/** Everything held about one entity. */
export interface EntityProfile {
  readonly entity: KnowledgeEntity
  /** The facts no other fact replaced, oldest first. */
  readonly facts: readonly KnowledgeFact[]
  readonly openCommitments: readonly KnowledgeCommitment[]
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

/** The durable knowledge store: reads are synchronous over the loaded state, writes are saved in order. */
export interface KnowledgeStore {
  entities(): KnowledgeEntity[]
  entity(id: string): KnowledgeEntity | undefined
  /** Entities whose name or an alias equals `query` (ignoring case and accents), then those that contain it. */
  findEntities(query: string, kind?: KnowledgeEntityKind): KnowledgeEntity[]
  /** Throws {@link KnowledgeNotFoundError} for an unknown id. */
  profile(entityId: string): EntityProfile
  /** Open commitments, those with a due date first (earliest first), then by when they were recorded. */
  openCommitments(filter?: OpenCommitmentFilter): KnowledgeCommitment[]
  /**
   * Record a fact about the entity `input.entity` names, creating the entity when no entity has the
   * name. Rejects with {@link KnowledgeConflictError} when the name answers to several entities or
   * `supersedes` names a fact already replaced or about another entity.
   */
  recordFact(input: RecordFactInput): Promise<RecordedFact>
  recordCommitment(input: RecordCommitmentInput): Promise<RecordedCommitment>
  /** Mark an open commitment done. Rejects with {@link KnowledgeNotFoundError} or, when it is already done, {@link KnowledgeConflictError}. */
  completeCommitment(id: string, options?: { readonly note?: string }): Promise<KnowledgeCommitment>
  /**
   * The entity's facts (current and replaced) and commitments (open and done) as dated events,
   * oldest first. Throws {@link KnowledgeNotFoundError} for an unknown id.
   */
  timeline(entityId: string): KnowledgeTimeline
  /**
   * Put the file back as it was at `commit` of the store's checkpoints, and commit that as a new
   * checkpoint, so the restore itself can be undone. Rejects with {@link KnowledgeInputError} when
   * the store was opened without checkpoints, `KnowledgeCheckpointError` for an unknown commit and
   * `KnowledgeStoreError` when that version cannot be read as knowledge (nothing is changed then).
   */
  restore(commit: string): Promise<KnowledgeCheckpoint | undefined>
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
   * change and restore (see `knowledge-vault.ts`); with `checkpoints`, the pages are committed with
   * the file. The vault is written from the file: a page write that fails never undoes the change,
   * the error goes to `onError`, and the next change writes the whole vault again.
   */
  readonly vault?: {
    readonly onError: (error: unknown) => void
  }
}

interface MutableState {
  entities: Map<string, KnowledgeEntity>
  facts: Map<string, KnowledgeFact>
  commitments: Map<string, KnowledgeCommitment>
}

const MAX_TEXT_CHARS = 4_000

/**
 * Open the store at `filePath`, reading it synchronously so a host can refuse its start on a bad
 * file before it installs anything. An absent file is an empty store; a bad one raises
 * `KnowledgeStoreError`. Every mutation writes a temporary file with mode 0600 beside it and renames
 * it over the file, and mutations run one after another, so the file is always whole.
 */
export function createKnowledgeStore(
  filePath: string,
  options: CreateKnowledgeStoreOptions = {},
): KnowledgeStore {
  const now = options.now ?? Date.now
  const checkpoints = options.checkpoints
  const vault = options.vault
  let state: KnowledgeState = loadKnowledge(filePath)
  let seen = identityOf(filePath)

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

  const checkpoint = async (message: string): Promise<KnowledgeCheckpoint | undefined> => {
    if (checkpoints === undefined) return undefined
    try {
      return await checkpoints.history.commit(message)
    } catch (error) {
      checkpoints.onError(error)
      return undefined
    }
  }

  // A mutation works on a copy, and the copy replaces the held state only once it is saved, so a
  // refused write (EACCES, ENOSPC) leaves memory as it is on disk.
  let chain: Promise<unknown> = Promise.resolve()
  const serialized = <T>(
    mutation: (next: MutableState) => T,
    describe: (result: T) => string,
  ): Promise<T> => {
    const done = chain.then(async () => {
      const held = current()
      const next: MutableState = {
        entities: new Map(held.entities),
        facts: new Map(held.facts),
        commitments: new Map(held.commitments),
      }
      const result = mutation(next)
      await saveKnowledge(filePath, next)
      state = next
      seen = identityOf(filePath)
      await writeVaultOf(filePath, vault, next)
      await checkpoint(describe(result))
      return result
    })
    chain = done.catch(() => undefined)
    return done
  }

  return {
    entities: () => [...current().entities.values()],
    entity: (id) => current().entities.get(id),
    findEntities: (query, kind) => findEntities(current(), query, kind),
    profile: (entityId) => profileOf(current(), entityId),
    openCommitments: (filter = {}) => openCommitments(current(), filter),
    timeline: (entityId) => timelineOf(current(), entityId),
    restore: async (commit) => {
      if (checkpoints === undefined) {
        throw new KnowledgeInputError('this knowledge store keeps no checkpoints to restore from')
      }
      const text = await checkpoints.history.read(commit)
      const restored = parseKnowledge(text, `${filePath} at ${commit}`)
      const done = chain.then(async () => {
        await saveKnowledge(filePath, restored)
        state = restored
        seen = identityOf(filePath)
        await writeVaultOf(filePath, vault, restored)
        return checkpoint(`restore ${commit}`)
      })
      chain = done.catch(() => undefined)
      return done
    },
    recordFact: async (input) => {
      const statement = requireText('statement', input.statement)
      const source = checkSource(input.source)
      const claimKind = input.claimKind ?? 'fact'
      checkOneOf('claimKind', KNOWLEDGE_CLAIM_KINDS, claimKind)
      return serialized(
        (next) => {
          const at = now()
          const { entity, created } = resolveEntity(next, input.entity, at)
          const fact: KnowledgeFact = {
            id: newId('fact', next.facts),
            entityId: entity.id,
            statement,
            claimKind,
            source,
            recordedAt: at,
          }
          if (input.supersedes !== undefined) {
            const old = replaceableFact(next, input.supersedes, entity)
            next.facts.set(old.id, { ...old, supersededBy: fact.id, supersededAt: at })
          }
          next.facts.set(fact.id, fact)
          return { entity, fact, entityCreated: created }
        },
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
        (next) => {
          const at = now()
          const { entity, created } = resolveEntity(next, input.entity, at)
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
  }
}

/** Write the vault of `state` beside `filePath`; a failure goes to `vault.onError`, never undoing the change. */
async function writeVaultOf(
  filePath: string,
  vault: CreateKnowledgeStoreOptions['vault'],
  state: KnowledgeState,
): Promise<void> {
  if (vault === undefined) return
  try {
    await writeKnowledgeVault(dirname(filePath), state)
  } catch (error) {
    vault.onError(error)
  }
}

/** The file's inode, size and modification time, or `absent`: what tells that the file was replaced. */
function identityOf(filePath: string): string {
  try {
    const stat = statSync(filePath)
    return `${String(stat.ino)}:${String(stat.size)}:${String(stat.mtimeMs)}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    throw error
  }
}

const TIMELINE_ORDER: Readonly<Record<KnowledgeTimelineEntry['type'], number>> = {
  entity_created: 0,
  fact_recorded: 1,
  commitment_recorded: 1,
  fact_superseded: 2,
  commitment_completed: 3,
}

function timelineOf(state: KnowledgeState, entityId: string): KnowledgeTimeline {
  const entity = state.entities.get(entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const entries: KnowledgeTimelineEntry[] = [
    { type: 'entity_created', at: entity.createdAt, entity },
  ]
  for (const fact of state.facts.values()) {
    if (fact.entityId !== entityId) continue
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
  }
  for (const commitment of state.commitments.values()) {
    if (commitment.entityId !== entityId) continue
    entries.push({ type: 'commitment_recorded', at: commitment.recordedAt, commitment })
    if (commitment.completedAt !== undefined) {
      entries.push({ type: 'commitment_completed', at: commitment.completedAt, commitment })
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

function findEntities(
  state: KnowledgeState,
  query: string,
  kind?: KnowledgeEntityKind,
): KnowledgeEntity[] {
  const needle = normalizeName(query)
  if (needle.length === 0) return []
  const candidates = [...state.entities.values()].filter(
    (e) => kind === undefined || e.kind === kind,
  )
  const exact = candidates.filter((e) => namesOf(e).includes(needle))
  const partial = candidates.filter(
    (e) => !exact.includes(e) && namesOf(e).some((name) => name.includes(needle)),
  )
  return [...exact, ...partial]
}

function profileOf(state: KnowledgeState, entityId: string): EntityProfile {
  const entity = state.entities.get(entityId)
  if (entity === undefined) throw new KnowledgeNotFoundError('entity', entityId)
  const facts = [...state.facts.values()].filter(
    (f) => f.entityId === entityId && f.supersededBy === undefined,
  )
  return { entity, facts, openCommitments: openCommitments(state, { entityId }) }
}

function openCommitments(
  state: KnowledgeState,
  filter: OpenCommitmentFilter,
): KnowledgeCommitment[] {
  const open = [...state.commitments.values()].filter(
    (c) =>
      c.status === 'open' &&
      (filter.entityId === undefined || c.entityId === filter.entityId) &&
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

/** The current fact `id` about `entity`, which a new fact may replace. */
function replaceableFact(next: MutableState, id: string, entity: KnowledgeEntity): KnowledgeFact {
  const old = next.facts.get(id)
  if (old === undefined) throw new KnowledgeNotFoundError('fact', id)
  if (old.entityId !== entity.id) {
    throw new KnowledgeConflictError(`fact ${old.id} is about another entity than ${entity.name}`)
  }
  if (old.supersededBy !== undefined) {
    throw new KnowledgeConflictError(`fact ${old.id} was already replaced by ${old.supersededBy}`)
  }
  return old
}

/** The entity `ref` names: by id, by an exact name or alias of the same kind, or a new one. */
function resolveEntity(
  next: MutableState,
  ref: EntityRef,
  at: number,
): { entity: KnowledgeEntity; created: boolean } {
  if ('id' in ref) {
    const entity = next.entities.get(ref.id)
    if (entity === undefined) throw new KnowledgeNotFoundError('entity', ref.id)
    return { entity, created: false }
  }
  const name = requireText('entity name', ref.name)
  const aliases = (ref.aliases ?? []).map((alias) => requireText('alias', alias))
  if (ref.kind !== undefined) checkOneOf('kind', KNOWLEDGE_ENTITY_KINDS, ref.kind)
  const wanted = normalizeName(name)
  const matches = [...next.entities.values()].filter(
    (e) => (ref.kind === undefined || e.kind === ref.kind) && namesOf(e).includes(wanted),
  )
  if (matches.length > 1) {
    const listed = matches.map((e) => `${e.id} (${e.kind} ${e.name})`).join(', ')
    throw new KnowledgeConflictError(
      `${JSON.stringify(name)} names ${String(matches.length)} entities: ${listed}; give the kind`,
    )
  }
  const held = matches.at(0)
  if (held !== undefined) return { entity: withAliases(next, held, aliases, at), created: false }
  const entity: KnowledgeEntity = {
    id: newId('entity', next.entities),
    kind: ref.kind ?? 'other',
    name,
    aliases: dedupeNames(aliases.filter((alias) => normalizeName(alias) !== wanted)),
    createdAt: at,
    updatedAt: at,
  }
  next.entities.set(entity.id, entity)
  return { entity, created: true }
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

const ID_PREFIX = { entity: 'ent', fact: 'fact', commitment: 'com' } as const

function newId(kind: keyof typeof ID_PREFIX, taken: ReadonlyMap<string, unknown>): string {
  for (;;) {
    const id = `${ID_PREFIX[kind]}-${globalThis.crypto.randomUUID().slice(0, 8)}`
    if (!taken.has(id)) return id
  }
}

function requireText(field: string, value: string): string {
  const text = value.trim()
  if (text.length === 0) throw new KnowledgeInputError(`${field} is empty`)
  if (text.length > MAX_TEXT_CHARS) {
    throw new KnowledgeInputError(
      `${field} is ${String(text.length)} characters; the limit is ${String(MAX_TEXT_CHARS)}`,
    )
  }
  return text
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
    default:
      throw new KnowledgeInputError(
        `source kind must be conversation or url, got ${JSON.stringify((source as { kind: unknown }).kind)}`,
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
