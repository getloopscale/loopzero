/**
 * Full-text search over the knowledge store (OC-121): a SQLite FTS5 index kept beside the store
 * file, rebuilt from the store's JSON (the record that counts) and never committed with it.
 *
 * One document per standing entity, current or replaced claim, commitment and connection; a
 * withdrawn record is never indexed. Fields are weighted by BM25: the entity's name 8, its aliases
 * and field values 6, the body (the statement, description or connection) 1. The tokenizer is
 * `porter unicode61 remove_diacritics 2`: accents are folded, and English inflections match
 * (`run`, `running`); on a mixed Portuguese and English corpus of 18 records and 20 queries it found
 * 90% of the expected records in the top three at 100% precision, against 75% without stemming.
 *
 * A query is searched with every word first; when nothing matches, with any word, leaving out
 * common Portuguese and English words. A replaced claim that matches answers with the claim that
 * replaced it, marked `via` the old one, so old wording still finds what is believed now.
 *
 * `better-sqlite3` is an optional peer dependency: without it (or without FTS5 in its SQLite) the
 * index refuses to open with {@link KnowledgeSearchUnavailableError}. There is no substring
 * fallback: a host either has search or tells its owner it does not.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   the only path opened is the index file the caller chose */
import { chmodSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'

import type { KnowledgeState } from './knowledge-file.js'
import type { KnowledgeStore } from './knowledge-store.js'
import {
  claimKindOf,
  KnowledgeError,
  KnowledgeInputError,
  type KnowledgeClaimKind,
  type KnowledgeEntity,
  type KnowledgeFact,
} from './knowledge-types.js'
import { hashText, isCurrentFact, survivorOf } from './knowledge-vault.js'

/** The record kinds a search can return. */
export const KNOWLEDGE_RECORD_KINDS = ['entity', 'fact', 'commitment', 'relationship'] as const
export type KnowledgeRecordKind = (typeof KNOWLEDGE_RECORD_KINDS)[number]

/** The default name of the index file, beside the store file. */
export const KNOWLEDGE_INDEX_FILE = 'knowledge.index.sqlite'

/** The index cannot open: `better-sqlite3` is not installed or its SQLite has no FTS5. Not retryable. */
export class KnowledgeSearchUnavailableError extends KnowledgeError {
  override readonly name = 'KnowledgeSearchUnavailableError'

  constructor(detail: string, options: { cause?: unknown } = {}) {
    super(`knowledge search is unavailable: ${detail}`, {
      code: 'KNOWLEDGE_SEARCH_UNAVAILABLE',
      isRetryable: false,
      ...options,
    })
  }
}

/** The part of a `better-sqlite3` statement the index uses. */
export interface SqliteStatement {
  run(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  get(...params: unknown[]): unknown
}

/** The part of a `better-sqlite3` database the index uses. */
export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  exec(sql: string): unknown
  transaction<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void
  close(): unknown
}

/** The `better-sqlite3` constructor, or any constructor with its shape. */
export type SqliteDriver = new (file: string) => SqliteDatabase

export interface CreateKnowledgeIndexOptions {
  readonly store: KnowledgeStore
  /** The index file; `:memory:` keeps it in memory. */
  readonly file: string
  /** Where the driver comes from. Default: `require('better-sqlite3')`. */
  readonly loadDriver?: () => SqliteDriver
}

export interface KnowledgeSearchOptions {
  readonly recordKinds?: readonly KnowledgeRecordKind[]
  /** Only claims of these kinds (other record kinds are left out when given). */
  readonly claimKinds?: readonly KnowledgeClaimKind[]
  /** `current` (default): what is believed now, a replaced claim answering with its replacement; `all`: replaced claims too, as they are. */
  readonly lifecycle?: 'current' | 'all'
  /** 1 to 50, default 20. */
  readonly limit?: number
  /** 0 to 500, default 0. */
  readonly offset?: number
}

/** How many times the query's words were found in each field of a hit. */
export interface KnowledgeMatchCounts {
  readonly title: number
  readonly aliases: number
  readonly body: number
}

export interface KnowledgeSearchHit {
  readonly recordKind: KnowledgeRecordKind
  readonly id: string
  /** The entity the record belongs to (for a connection, where it starts). */
  readonly entityId: string
  readonly title: string
  readonly body: string
  /** The part of `body` around the words that matched, or its beginning when they are elsewhere. */
  readonly snippet: string
  /** BM25: lower is better. */
  readonly score: number
  readonly matched: KnowledgeMatchCounts
  /** `current`, `replaced`, `open` or `done`. */
  readonly state: string
  /** The replaced claim whose words matched, when this hit is its current replacement. */
  readonly via?: string
}

export interface KnowledgeSearchResult {
  readonly hits: readonly KnowledgeSearchHit[]
  /** `all`: every word matched; `any`: no record had every word, so any word was searched. */
  readonly queryMode: 'all' | 'any' | 'none'
}

export interface KnowledgeIndex {
  /** Search the store as it is now (the index catches up with it first). */
  search(query: string, options?: KnowledgeSearchOptions): KnowledgeSearchResult
  /** Bring the index up to the store; returns how many documents changed. */
  refresh(): number
  close(): void
}

const SCHEMA_VERSION = '1'
const TOKENIZER = 'porter unicode61 remove_diacritics 2'
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const MAX_OFFSET = 500
const MAX_QUERY_TERMS = 32
const HIT_OPEN = '\u0001'
const HIT_CLOSE = '\u0002'
/** How many words a snippet has, at most. SQLite takes up to 64. */
const SNIPPET_WORDS = 32

/** Common words left out of an any-word search, Portuguese and English. */
const STOPWORDS = new Set(
  (
    'a o as os um uma uns umas de do da dos das em no na nos nas por para pra com sem sob sobre e ou que se ' +
    'é foi ser são era como mais menos já não sim eu tu ele ela nós vós eles elas me te lhe meu minha seu sua ' +
    'isso isto aquilo esse essa este esta qual quais quem quando onde porque ao aos à às pelo pela pelos pelas ' +
    'the an of to in on at for with by from and or but is are was were be been being it its this that these ' +
    'those what which who whom whose when where why how do does did have has had i you he she we they my your ' +
    'our their me him her us them about as into than then so not no yes can could would should will shall'
  ).split(' '),
)

/** One searchable record, as both indexes take it. */
export interface IndexedDocument {
  readonly id: string
  readonly recordKind: KnowledgeRecordKind
  readonly claimKind: string
  readonly state: string
  readonly entityId: string
  readonly title: string
  readonly aliases: string
  readonly body: string
}

/**
 * Open (or create) the index at `options.file` over `options.store`. Throws
 * {@link KnowledgeSearchUnavailableError} when the driver cannot be loaded or has no FTS5.
 */
export function createKnowledgeIndex(options: CreateKnowledgeIndexOptions): KnowledgeIndex {
  const Driver = loadDriver(options.loadDriver)
  if (options.file !== ':memory:')
    mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 })
  let db: SqliteDatabase
  try {
    db = new Driver(options.file)
  } catch (error) {
    throw new KnowledgeSearchUnavailableError(`cannot open ${options.file}`, { cause: error })
  }
  try {
    prepareSchema(db)
  } catch (error) {
    db.close()
    if (error instanceof KnowledgeError) throw error
    throw new KnowledgeSearchUnavailableError('its SQLite has no FTS5 with the porter tokenizer', {
      cause: error,
    })
  }
  if (options.file !== ':memory:') chmodSync(options.file, 0o600)
  const { store } = options
  let indexed: KnowledgeState | undefined

  const refresh = (): number => {
    const state = store.snapshot()
    if (state === indexed) return 0
    const changed = sync(db, documentsOf(state))
    indexed = state
    return changed
  }

  return {
    refresh,
    close: () => {
      db.close()
    },
    search: (query, searchOptions = {}) => {
      refresh()
      return search(db, store.snapshot(), query, searchOptions)
    },
  }
}

function loadDriver(load: (() => SqliteDriver) | undefined): SqliteDriver {
  try {
    if (load !== undefined) return load()
    const required = createRequire(import.meta.url)('better-sqlite3') as
      | SqliteDriver
      | { default: SqliteDriver }
    return typeof required === 'function' ? required : required.default
  } catch (error) {
    throw new KnowledgeSearchUnavailableError(
      'the optional dependency better-sqlite3 cannot be loaded; install it beside loopzero-agents',
      { cause: error },
    )
  }
}

function prepareSchema(db: SqliteDatabase): void {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const version = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as
    | { value: string }
    | undefined
  if (version?.value !== `${SCHEMA_VERSION}:${TOKENIZER}`) {
    db.exec('DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS docs_fts')
  }
  db.exec(
    'CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, hash TEXT NOT NULL, fts_rowid INTEGER NOT NULL)',
  )
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(id UNINDEXED, record_kind UNINDEXED, claim_kind UNINDEXED, state UNINDEXED, entity_id UNINDEXED, title, aliases, body, tokenize='${TOKENIZER}')`,
  )
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
    `${SCHEMA_VERSION}:${TOKENIZER}`,
  )
}

/** Write the documents that changed, remove those gone; how many changed. */
function sync(db: SqliteDatabase, documents: readonly IndexedDocument[]): number {
  const held = new Map(
    (
      db.prepare('SELECT id, hash, fts_rowid FROM docs').all() as {
        id: string
        hash: string
        fts_rowid: number
      }[]
    ).map((row) => [row.id, row]),
  )
  const insertFts = db.prepare(
    'INSERT INTO docs_fts (id, record_kind, claim_kind, state, entity_id, title, aliases, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const deleteFts = db.prepare('DELETE FROM docs_fts WHERE rowid = ?')
  const upsertDoc = db.prepare('INSERT OR REPLACE INTO docs (id, hash, fts_rowid) VALUES (?, ?, ?)')
  const deleteDoc = db.prepare('DELETE FROM docs WHERE id = ?')
  let changed = 0
  db.transaction(() => {
    const seen = new Set<string>()
    for (const document of documents) {
      seen.add(document.id)
      const hash = hashText(JSON.stringify(document))
      const row = held.get(document.id)
      // eslint-disable-next-line security/detect-possible-timing-attacks -- a content hash, not a secret
      if (row?.hash === hash) continue
      if (row !== undefined) deleteFts.run(row.fts_rowid)
      const inserted = insertFts.run(
        document.id,
        document.recordKind,
        document.claimKind,
        document.state,
        document.entityId,
        document.title,
        document.aliases,
        document.body,
      ) as { lastInsertRowid: number | bigint }
      upsertDoc.run(document.id, hash, Number(inserted.lastInsertRowid))
      changed++
    }
    for (const [id, row] of held) {
      if (seen.has(id)) continue
      deleteFts.run(row.fts_rowid)
      deleteDoc.run(id)
      changed++
    }
  })()
  return changed
}

/** The documents of `state`: standing entities, claims not withdrawn, commitments, connections not withdrawn. */
export function documentsOf(state: KnowledgeState): IndexedDocument[] {
  const documents: IndexedDocument[] = []
  const owner = (entityId: string): KnowledgeEntity | undefined => survivorOf(state, entityId)
  const names = (entity: KnowledgeEntity): string =>
    [
      ...entity.aliases,
      ...Object.values(entity.fields ?? {})
        .flat()
        .map(String),
    ].join(' ')
  for (const entity of state.entities.values()) {
    if (entity.mergedInto !== undefined) continue
    documents.push({
      id: entity.id,
      recordKind: 'entity',
      claimKind: '',
      state: 'current',
      entityId: entity.id,
      title: entity.name,
      aliases: names(entity),
      body: entity.kind,
    })
  }
  for (const fact of state.facts.values()) {
    const entity = owner(fact.entityId)
    if (entity === undefined || fact.withdrawnAt !== undefined) continue
    documents.push({
      id: fact.id,
      recordKind: 'fact',
      claimKind: claimKindOf(fact),
      state: isCurrentFact(fact) ? 'current' : 'replaced',
      entityId: entity.id,
      title: entity.name,
      aliases: names(entity),
      body: fact.statement,
    })
  }
  for (const commitment of state.commitments.values()) {
    const entity = owner(commitment.entityId)
    if (entity === undefined) continue
    documents.push({
      id: commitment.id,
      recordKind: 'commitment',
      claimKind: '',
      state: commitment.status,
      entityId: entity.id,
      title: entity.name,
      aliases: names(entity),
      body: commitment.description,
    })
  }
  for (const edge of state.relationships.values()) {
    const from = owner(edge.fromId)
    const to = owner(edge.toId)
    if (from === undefined || to === undefined || edge.withdrawnAt !== undefined) continue
    documents.push({
      id: edge.id,
      recordKind: 'relationship',
      claimKind: '',
      state: 'current',
      entityId: from.id,
      title: `${from.name} ${to.name}`,
      aliases: `${names(from)} ${names(to)}`,
      body: `${from.name} ${edge.label.replace(/_/g, ' ')} ${to.name}`,
    })
  }
  return documents
}

interface Row {
  readonly id: string
  readonly record_kind: KnowledgeRecordKind
  readonly claim_kind: string
  readonly state: string
  readonly entity_id: string
  readonly title: string
  readonly aliases: string
  readonly body: string
  readonly score: number
  readonly title_hl: string
  readonly aliases_hl: string
  readonly body_hl: string
  readonly snippet: string
}

// eslint-disable-next-line complexity -- each filter of a query is optional
function search(
  db: SqliteDatabase,
  state: KnowledgeState,
  query: string,
  options: KnowledgeSearchOptions,
): KnowledgeSearchResult {
  const limit = bounded('limit', options.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT)
  const offset = bounded('offset', options.offset ?? 0, 0, MAX_OFFSET)
  const words = wordsOf(query)
  if (words.length === 0) return { hits: [], queryMode: 'none' }
  const kinds =
    options.recordKinds ?? (options.claimKinds === undefined ? KNOWLEDGE_RECORD_KINDS : ['fact'])
  const claimKinds = options.claimKinds
  const lifecycle = options.lifecycle ?? 'current'
  // Filters run in SQL so a page is a page of what the caller asked for.
  const filters = [
    `record_kind IN (${kinds.map(() => '?').join(', ')})`,
    ...(claimKinds === undefined
      ? []
      : [`claim_kind IN (${claimKinds.map(() => '?').join(', ')})`]),
  ]
  const statement = db.prepare(
    `SELECT id, record_kind, claim_kind, state, entity_id, title, aliases, body,
       bm25(docs_fts, 0, 0, 0, 0, 0, 8, 6, 1) AS score,
       highlight(docs_fts, 5, '${HIT_OPEN}', '${HIT_CLOSE}') AS title_hl,
       highlight(docs_fts, 6, '${HIT_OPEN}', '${HIT_CLOSE}') AS aliases_hl,
       highlight(docs_fts, 7, '${HIT_OPEN}', '${HIT_CLOSE}') AS body_hl,
       snippet(docs_fts, 7, '', '', '…', ${String(SNIPPET_WORDS)}) AS snippet
     FROM docs_fts WHERE docs_fts MATCH ? AND ${filters.join(' AND ')}
     ORDER BY score, id LIMIT ?`,
  )
  const window = Math.min((offset + limit) * 3 + 10, 2_000)
  const run = (terms: readonly string[], operator: 'AND' | 'OR'): Row[] =>
    statement.all(
      terms.map((term) => `"${term}"`).join(` ${operator} `),
      ...kinds,
      ...(claimKinds ?? []),
      window,
    ) as Row[]
  let queryMode: 'all' | 'any' = 'all'
  let rows = run(words, 'AND')
  if (rows.length === 0) {
    const meaningful = words.filter((word) => !STOPWORDS.has(word))
    if (meaningful.length === 0) return { hits: [], queryMode: 'none' }
    queryMode = 'any'
    rows = run(meaningful, 'OR')
  }
  const direct: KnowledgeSearchHit[] = []
  const later: KnowledgeSearchHit[] = []
  const taken = new Set<string>()
  for (const row of rows) {
    const hit = hitOf(row)
    if (lifecycle === 'all' || row.state !== 'replaced') {
      if (!taken.has(hit.id)) {
        taken.add(hit.id)
        direct.push(hit)
      }
      continue
    }
    const current = currentReplacement(state, row.id)
    if (current === undefined || taken.has(current.id)) continue
    const entity = survivorOf(state, current.entityId)
    if (entity === undefined) continue
    taken.add(current.id)
    const body = current.statement
    const snippet = beginningOf(body)
    later.push({ ...hit, id: current.id, body, snippet, state: 'current', via: row.id })
  }
  return { hits: [...direct, ...later].slice(offset, offset + limit), queryMode }
}

function hitOf(row: Row): KnowledgeSearchHit {
  return {
    recordKind: row.record_kind,
    id: row.id,
    entityId: row.entity_id,
    title: row.title,
    body: row.body,
    snippet: row.snippet,
    score: row.score,
    matched: {
      title: countHits(row.title_hl),
      aliases: countHits(row.aliases_hl),
      body: countHits(row.body_hl),
    },
    state: row.state,
  }
}

/** As much of `text` as a snippet holds: the words that matched are not in it. */
export function beginningOf(text: string): string {
  const words = text.split(/\s+/)
  return words.length <= SNIPPET_WORDS ? text : `${words.slice(0, SNIPPET_WORDS).join(' ')}…`
}

/** The current claim that replaced `id`, following replacements to the end; none when it was withdrawn. */
export function currentReplacement(state: KnowledgeState, id: string): KnowledgeFact | undefined {
  let fact = state.facts.get(id)
  for (let hop = 0; fact?.supersededBy !== undefined && hop < 64; hop++) {
    fact = state.facts.get(fact.supersededBy)
  }
  return fact !== undefined && isCurrentFact(fact) ? fact : undefined
}

function countHits(highlighted: string): number {
  return highlighted.split(HIT_OPEN).length - 1
}

/** The words of `query`, folded the way the tokenizer folds them, at most 32. */
function wordsOf(query: string): string[] {
  const words = query
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
  return [...new Set(words)].slice(0, MAX_QUERY_TERMS)
}

export function bounded(field: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new KnowledgeInputError(
      `${field} must be an integer from ${String(min)} to ${String(max)}, got ${String(value)}`,
    )
  }
  return value
}
