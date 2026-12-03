/**
 * The knowledge store's file: read and checked whole on open, written whole on every change through
 * a temporary sibling renamed over it, with mode 0600, as the schedule's job store is.
 *
 * Version 2 adds relationships, pins and the projection of the vault (for each page, the hashes of
 * what the store last wrote there, which is what tells a hand edit apart). A version 1 file is read
 * as it is and written back as version 2 on the next change.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   every path here is the one store file the caller chose or the temporary sibling the SDK writes;
   nothing in a path comes from a record, a prompt or a model answer */
import { readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { atomicWriteJson } from 'loopzero-sdk/persistence'

import {
  COMMITMENT_DIRECTIONS,
  KNOWLEDGE_ASSERTION_ORIGINS,
  KNOWLEDGE_CLAIM_KINDS,
  KnowledgeStoreError,
  type CommitmentDirection,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeFact,
  type KnowledgePin,
  type KnowledgeRelationship,
} from './knowledge-types.js'

/** What the store last wrote to one vault page, and a conflict a hand edit of it raised. */
export interface ProjectedPage {
  readonly entityId: string
  /** SHA-256 of the whole page as written. */
  readonly pageHash: string
  /** SHA-256 of the entity's name, aliases, type and fields as written in the frontmatter. */
  readonly entityHash: string
  /** SHA-256 of each item as written, by record id. */
  readonly items: Readonly<Record<string, string>>
  /** Set while a hand edit of the page conflicts with the store; the page is not rewritten then. */
  readonly conflict?: {
    readonly detectedAt: number
    /** SHA-256 of the page the conflict was found on, so the same page is not reported twice. */
    readonly pageHash: string
    /** The copy of that page, relative to the vault directory. */
    readonly copy: string
  }
}

export interface KnowledgeState {
  readonly entities: ReadonlyMap<string, KnowledgeEntity>
  readonly facts: ReadonlyMap<string, KnowledgeFact>
  readonly commitments: ReadonlyMap<string, KnowledgeCommitment>
  readonly relationships: ReadonlyMap<string, KnowledgeRelationship>
  readonly pins: ReadonlyMap<string, KnowledgePin>
  /** By page path, relative to the vault directory. */
  readonly projection: ReadonlyMap<string, ProjectedPage>
}

/** A store with no record. */
function emptyKnowledgeState(): KnowledgeState {
  return {
    entities: new Map(),
    facts: new Map(),
    commitments: new Map(),
    relationships: new Map(),
    pins: new Map(),
    projection: new Map(),
  }
}

const STORE_VERSION = 2
const READABLE_VERSIONS: readonly unknown[] = [1, 2]
const ENTITY_TYPE = /^[a-z][a-z0-9_-]{0,47}$/
const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
export const DUE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

type Fail = (detail: string) => never

/**
 * The state held in `filePath`: empty when the file is absent; {@link KnowledgeStoreError} when it
 * does not parse, has another version, or holds a malformed record or one that points at a missing
 * entity or fact. Any other read error (EACCES) is thrown as it is.
 */
export function loadKnowledge(filePath: string): KnowledgeState {
  let text: string
  try {
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyKnowledgeState()
    throw error
  }
  return parseKnowledge(text, filePath)
}

/**
 * The state `text` holds, checked as {@link loadKnowledge} checks a file; `label` names the text in
 * the {@link KnowledgeStoreError} it raises (the file, or a checkpoint of it).
 */
export function parseKnowledge(text: string, label: string): KnowledgeState {
  const fail: Fail = (detail) => {
    throw new KnowledgeStoreError(label, detail)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return fail(`not JSON (${(error as Error).message})`)
  }
  if (!isRecord(parsed)) return fail('not a JSON object')
  if (!READABLE_VERSIONS.includes(parsed.version)) {
    fail(
      `unknown store version ${JSON.stringify(parsed.version)} (expected 1 or ${String(STORE_VERSION)})`,
    )
  }
  const listed = (key: string): unknown[] => {
    const value = parsed[key]
    return Array.isArray(value) ? value : fail(`has no ${key} array`)
  }
  // Version 1 has none of these: absent is empty there, and required from version 2 on.
  const later = (key: string): unknown[] => (parsed.version === 1 ? [] : listed(key))
  const entities = indexById(listed('entities').map(readEntity(fail)), 'entity', fail)
  const facts = indexById(listed('facts').map(readFact(fail)), 'fact', fail)
  const commitments = indexById(listed('commitments').map(readCommitment(fail)), 'commitment', fail)
  const relationships = indexById(
    later('relationships').map(readRelationship(fail)),
    'relationship',
    fail,
  )
  const pins = indexById(later('pins').map(readPin(fail)), 'pin', fail)
  const projection =
    parsed.version === 1
      ? new Map<string, ProjectedPage>()
      : readProjection(parsed.projection, fail)
  for (const record of [...facts.values(), ...commitments.values()]) {
    if (!entities.has(record.entityId)) {
      fail(`${record.id} points at missing entity ${record.entityId}`)
    }
  }
  for (const fact of facts.values()) {
    if (fact.supersededBy !== undefined && !facts.has(fact.supersededBy)) {
      fail(`${fact.id} is replaced by missing fact ${fact.supersededBy}`)
    }
  }
  for (const entity of entities.values()) {
    if (entity.mergedInto !== undefined && !entities.has(entity.mergedInto)) {
      fail(`${entity.id} is merged into missing entity ${entity.mergedInto}`)
    }
  }
  for (const edge of relationships.values()) {
    for (const end of [edge.fromId, edge.toId]) {
      if (!entities.has(end)) fail(`${edge.id} points at missing entity ${end}`)
    }
  }
  for (const pin of pins.values()) {
    if (pin.entityId !== undefined && !entities.has(pin.entityId)) {
      fail(`${pin.id} points at missing entity ${pin.entityId}`)
    }
  }
  return { entities, facts, commitments, relationships, pins, projection }
}

/** Write `state` to `filePath` atomically, creating its directory with mode 0700. */
export async function saveKnowledge(filePath: string, state: KnowledgeState): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: DIRECTORY_MODE })
  await atomicWriteJson(
    filePath,
    {
      version: STORE_VERSION,
      entities: [...state.entities.values()],
      facts: [...state.facts.values()],
      commitments: [...state.commitments.values()],
      relationships: [...state.relationships.values()],
      pins: [...state.pins.values()],
      projection: Object.fromEntries(state.projection),
    },
    { mode: FILE_MODE },
  )
}

function indexById<T extends { readonly id: string }>(
  records: T[],
  kind: string,
  fail: Fail,
): Map<string, T> {
  const map = new Map<string, T>()
  for (const record of records) {
    if (map.has(record.id)) fail(`holds ${kind} id ${record.id} twice`)
    map.set(record.id, record)
  }
  return map
}

const readEntity =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgeEntity => {
    const label = `entity ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'name'], label, fail)
    // Any type name: the ontology may have changed since, and a type it no longer declares is a
    // diagnostic of the store, not a reason to refuse the file.
    if (typeof raw.kind !== 'string' || !ENTITY_TYPE.test(raw.kind)) {
      fail(`${label} has no kind`)
    }
    if (!Array.isArray(raw.aliases) || !raw.aliases.every(isNonEmptyString)) {
      fail(`${label} has no aliases array of strings`)
    }
    requireNumbers(raw, ['createdAt', 'updatedAt'], label, fail)
    optional(raw, 'fields', isRecord, label, fail)
    optional(raw, 'mergedInto', isNonEmptyString, label, fail)
    optional(raw, 'mergedAt', isNumber, label, fail)
    optional(raw, 'mergeReason', isNonEmptyString, label, fail)
    optional(raw, 'mergeAdded', isMergeAdded, label, fail)
    return raw as unknown as KnowledgeEntity
  }

const readFact =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgeFact => {
    const label = `fact ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'entityId', 'statement'], label, fail)
    optional(raw, 'claimKind', isClaimKind, label, fail)
    optional(raw, 'assertionOrigin', isAssertionOrigin, label, fail)
    optional(raw, 'heldBy', isNonEmptyString, label, fail)
    readStoredSource(raw.source, label, fail)
    requireNumbers(raw, ['recordedAt'], label, fail)
    optional(raw, 'supersededBy', isNonEmptyString, label, fail)
    optional(raw, 'supersededAt', isNumber, label, fail)
    optional(raw, 'withdrawnAt', isNumber, label, fail)
    optional(raw, 'withdrawReason', isNonEmptyString, label, fail)
    return raw as unknown as KnowledgeFact
  }

const readRelationship =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgeRelationship => {
    const label = `relationship ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'fromId', 'toId', 'label'], label, fail)
    readStoredSource(raw.source, label, fail)
    requireNumbers(raw, ['recordedAt'], label, fail)
    optional(raw, 'withdrawnAt', isNumber, label, fail)
    optional(raw, 'withdrawReason', isNonEmptyString, label, fail)
    return raw as unknown as KnowledgeRelationship
  }

const readPin =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgePin => {
    const label = `pin ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'summary'], label, fail)
    if (!Array.isArray(raw.triggers) || !raw.triggers.every(isNonEmptyString)) {
      fail(`${label} has no triggers array of strings`)
    }
    optional(raw, 'entityId', isNonEmptyString, label, fail)
    requireNumbers(raw, ['createdAt'], label, fail)
    return raw as unknown as KnowledgePin
  }

function readProjection(raw: unknown, fail: Fail): Map<string, ProjectedPage> {
  if (!isRecord(raw)) return fail('has no projection object')
  const pages = new Map<string, ProjectedPage>()
  for (const [path, page] of Object.entries(raw)) {
    const label = `projection of ${path}`
    if (!isRecord(page)) return fail(`${label} is not an object`)
    requireStrings(page, ['entityId', 'pageHash', 'entityHash'], label, fail)
    if (!isRecord(page.items) || !Object.values(page.items).every(isNonEmptyString)) {
      fail(`${label} has no items of hashes`)
    }
    if (page.conflict !== undefined) {
      const conflict = page.conflict
      if (
        !isRecord(conflict) ||
        !isNumber(conflict.detectedAt) ||
        !isNonEmptyString(conflict.pageHash) ||
        !isNonEmptyString(conflict.copy)
      ) {
        fail(`${label} has a malformed conflict`)
      }
    }
    pages.set(path, page as unknown as ProjectedPage)
  }
  return pages
}

const readCommitment =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgeCommitment => {
    const label = `commitment ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'entityId', 'description'], label, fail)
    if (!COMMITMENT_DIRECTIONS.includes(raw.direction as CommitmentDirection)) {
      fail(`${label} has an unknown direction`)
    }
    if (raw.status !== 'open' && raw.status !== 'done') fail(`${label} has an unknown status`)
    optional(raw, 'dueDate', isDueDate, label, fail)
    readStoredSource(raw.source, label, fail)
    requireNumbers(raw, ['recordedAt'], label, fail)
    optional(raw, 'completedAt', isNumber, label, fail)
    optional(raw, 'completionNote', isNonEmptyString, label, fail)
    return raw as unknown as KnowledgeCommitment
  }

function readStoredSource(raw: unknown, label: string, fail: Fail): void {
  if (!isRecord(raw)) return fail(`${label} has no source`)
  if (raw.kind === 'conversation') {
    if (!isNonEmptyString(raw.conversationId)) {
      fail(`${label} has a conversation source without conversationId`)
    }
  } else if (raw.kind === 'url') {
    if (!isNonEmptyString(raw.url)) fail(`${label} has a url source without url`)
  } else if (raw.kind === 'vault-edit') {
    if (!isNonEmptyString(raw.path) || !isNumber(raw.observedAt)) {
      fail(`${label} has a vault-edit source without path or observedAt`)
    }
  } else if (raw.kind === 'mail') {
    if (
      !isNonEmptyString(raw.messageId) ||
      !isNonEmptyString(raw.from) ||
      !isNumber(raw.receivedAt)
    ) {
      fail(`${label} has a mail source without messageId, from or receivedAt`)
    }
    optional(raw, 'subject', isNonEmptyString, `${label} source`, fail)
  } else if (raw.kind === 'chat') {
    requireStrings(
      raw,
      ['platform', 'channelId', 'messageId', 'author'],
      `${label} chat source`,
      fail,
    )
    requireNumbers(raw, ['postedAt'], `${label} chat source`, fail)
  } else if (raw.kind === 'meeting-notes') {
    if (!isNonEmptyString(raw.path) || !isNumber(raw.modifiedAt)) {
      fail(`${label} has a meeting-notes source without path or modifiedAt`)
    }
    optional(raw, 'title', isNonEmptyString, `${label} source`, fail)
  } else {
    fail(`${label} has a source of unknown kind`)
  }
  optional(raw, 'excerpt', isNonEmptyString, `${label} source`, fail)
}

function optional(
  raw: Record<string, unknown>,
  key: string,
  check: (value: unknown) => boolean,
  label: string,
  fail: Fail,
): void {
  if (raw[key] !== undefined && !check(raw[key])) fail(`${label} has a malformed ${key}`)
}

function requireStrings(
  raw: Record<string, unknown>,
  keys: readonly string[],
  label: string,
  fail: Fail,
): void {
  for (const key of keys) if (!isNonEmptyString(raw[key])) fail(`${label} has no ${key}`)
}

function requireNumbers(
  raw: Record<string, unknown>,
  keys: readonly string[],
  label: string,
  fail: Fail,
): void {
  for (const key of keys) if (!isNumber(raw[key])) fail(`${label} has no ${key}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isClaimKind(value: unknown): boolean {
  return (KNOWLEDGE_CLAIM_KINDS as readonly unknown[]).includes(value)
}

function isAssertionOrigin(value: unknown): boolean {
  return (KNOWLEDGE_ASSERTION_ORIGINS as readonly unknown[]).includes(value)
}

function isMergeAdded(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.aliases) &&
    value.aliases.every(isNonEmptyString) &&
    Array.isArray(value.fields) &&
    value.fields.every(isNonEmptyString)
  )
}

function isDueDate(value: unknown): boolean {
  return typeof value === 'string' && DUE_DATE_PATTERN.test(value)
}
