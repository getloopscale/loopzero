/**
 * The knowledge store's file: read and checked whole on open, written whole on every change through
 * a temporary sibling renamed over it, with mode 0600, as the schedule's job store is.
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
  KNOWLEDGE_CLAIM_KINDS,
  KNOWLEDGE_ENTITY_KINDS,
  KnowledgeStoreError,
  type CommitmentDirection,
  type KnowledgeCommitment,
  type KnowledgeEntity,
  type KnowledgeEntityKind,
  type KnowledgeFact,
} from './knowledge-types.js'

export interface KnowledgeState {
  readonly entities: ReadonlyMap<string, KnowledgeEntity>
  readonly facts: ReadonlyMap<string, KnowledgeFact>
  readonly commitments: ReadonlyMap<string, KnowledgeCommitment>
}

const STORE_VERSION = 1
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
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { entities: new Map(), facts: new Map(), commitments: new Map() }
    }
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
  if (parsed.version !== STORE_VERSION) {
    fail(
      `unknown store version ${JSON.stringify(parsed.version)} (expected ${String(STORE_VERSION)})`,
    )
  }
  const listed = (key: string): unknown[] => {
    const value = parsed[key]
    return Array.isArray(value) ? value : fail(`has no ${key} array`)
  }
  const entities = indexById(listed('entities').map(readEntity(fail)), 'entity', fail)
  const facts = indexById(listed('facts').map(readFact(fail)), 'fact', fail)
  const commitments = indexById(listed('commitments').map(readCommitment(fail)), 'commitment', fail)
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
  return { entities, facts, commitments }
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
    if (!KNOWLEDGE_ENTITY_KINDS.includes(raw.kind as KnowledgeEntityKind)) {
      fail(`${label} has an unknown kind`)
    }
    if (!Array.isArray(raw.aliases) || !raw.aliases.every(isNonEmptyString)) {
      fail(`${label} has no aliases array of strings`)
    }
    requireNumbers(raw, ['createdAt', 'updatedAt'], label, fail)
    return raw as unknown as KnowledgeEntity
  }

const readFact =
  (fail: Fail) =>
  (raw: unknown, index: number): KnowledgeFact => {
    const label = `fact ${String(index)}`
    if (!isRecord(raw)) return fail(`${label} is not an object`)
    requireStrings(raw, ['id', 'entityId', 'statement'], label, fail)
    optional(raw, 'claimKind', isClaimKind, label, fail)
    readStoredSource(raw.source, label, fail)
    requireNumbers(raw, ['recordedAt'], label, fail)
    optional(raw, 'supersededBy', isNonEmptyString, label, fail)
    optional(raw, 'supersededAt', isNumber, label, fail)
    return raw as unknown as KnowledgeFact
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

function isDueDate(value: unknown): boolean {
  return typeof value === 'string' && DUE_DATE_PATTERN.test(value)
}
