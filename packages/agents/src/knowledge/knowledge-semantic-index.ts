/**
 * Search by meaning over the knowledge store: one vector per record, kept in a vector store the
 * caller chooses. The vectors only say which records are close. What a hit says is read from the
 * knowledge store, so a record withdrawn, changed or hidden from a role since it was embedded is
 * never returned from an old vector.
 */
import { existsSync, readFileSync } from 'node:fs'

import { z } from 'zod'

import { writeFileAtomic } from '../dreaming/diary.js'

import type { KnowledgeState } from './knowledge-file.js'
import {
  beginningOf,
  bounded,
  currentReplacement,
  documentsOf,
  KNOWLEDGE_RECORD_KINDS,
  type IndexedDocument,
  type KnowledgeRecordKind,
  type KnowledgeSearchHit,
  type KnowledgeSearchOptions,
} from './knowledge-index.js'
import type { KnowledgeStore } from './knowledge-store.js'
import { KnowledgeError } from './knowledge-types.js'
import { hashText } from './knowledge-vault.js'

/**
 * The part of a vector store the index uses. The `VectorStore` of `loopzero-sdk`, which
 * `loopzero-rag` and `loopzero-storage-postgres` implement, fits it.
 */
export interface KnowledgeVectors {
  upsert(
    index: string,
    records: readonly {
      readonly id: string
      readonly vector: readonly number[]
      readonly text: string
      readonly metadata: Readonly<Record<string, string>>
    }[],
  ): Promise<void>
  /** The closest records first. */
  query(
    index: string,
    query: {
      readonly vector: readonly number[]
      readonly limit: number
      readonly filter: Readonly<Record<string, readonly string[]>>
    },
  ): Promise<readonly { readonly id: string; readonly score: number }[]>
  delete(index: string, ids: readonly string[]): Promise<void>
}

/** The embedding model or the vector store failed, so there is no search by meaning. Retryable. */
export class KnowledgeEmbeddingError extends KnowledgeError {
  override readonly name = 'KnowledgeEmbeddingError'

  constructor(detail: string, options: { cause?: unknown } = {}) {
    super(`knowledge search by meaning failed: ${detail}`, {
      code: 'KNOWLEDGE_EMBEDDING_FAILED',
      isRetryable: true,
      ...options,
    })
  }
}

export interface CreateKnowledgeSemanticIndexOptions {
  readonly store: KnowledgeStore
  readonly vectors: KnowledgeVectors
  /**
   * The index inside `vectors`. Name it after the embedding model and, for a shared store, the role
   * and scope: a new name embeds every record again.
   */
  readonly indexName: string
  /** One vector per text, in order, all from the same model. */
  readonly embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>
  /** Where it keeps what was embedded, so that a restart does not embed it again. */
  readonly file: string
  /**
   * Leave out hits less similar than this, from -1 to 1. What counts as close depends on the
   * embedding model. Default: none is left out, so every search finds something.
   */
  readonly minScore?: number
}

export type KnowledgeSemanticSearchOptions = Omit<KnowledgeSearchOptions, 'offset'>

/** `score` is the cosine similarity: higher is closer. */
export type KnowledgeSemanticHit = Omit<KnowledgeSearchHit, 'matched'>

export interface KnowledgeSemanticIndex {
  /** Search the store as it is now (the index catches up with it first). */
  search(query: string, options?: KnowledgeSemanticSearchOptions): Promise<KnowledgeSemanticHit[]>
  /** Embed what changed and remove what is gone; returns how many records changed. */
  refresh(): Promise<number>
}

const EMBED_BATCH = 64
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50

const EmbeddedFile = z.object({
  indexName: z.string(),
  records: z.record(z.string(), z.string()),
})

export function createKnowledgeSemanticIndex(
  options: CreateKnowledgeSemanticIndexOptions,
): KnowledgeSemanticIndex {
  const { store, vectors, indexName, embed, file, minScore = -1 } = options
  let embedded: Map<string, string> | undefined
  let indexed: KnowledgeState | undefined
  let last: Promise<unknown> = Promise.resolve()

  const save = (records: ReadonlyMap<string, string>): void => {
    writeFileAtomic(file, JSON.stringify({ indexName, records: Object.fromEntries(records) }))
  }

  const sync = async (): Promise<number> => {
    const state = store.snapshot()
    if (state === indexed) return 0
    embedded ??= readEmbedded(file, indexName)
    const records = embedded
    const documents = documentsOf(state)
    const standing = new Set(documents.map(({ id }) => id))
    const gone = [...records.keys()].filter((id) => !standing.has(id))
    const changed = documents
      .map((document) => ({ document, hash: hashText(JSON.stringify(document)) }))
      .filter(({ document, hash }) => records.get(document.id) !== hash)
    if (gone.length > 0) {
      await failingAs('the vector store refused a delete', () => vectors.delete(indexName, gone))
      for (const id of gone) records.delete(id)
      save(records)
    }
    for (let at = 0; at < changed.length; at += EMBED_BATCH) {
      const batch = changed.slice(at, at + EMBED_BATCH)
      const made = await vectorsOf(
        embed,
        batch.map(({ document }) => textOf(document)),
      )
      await failingAs('the vector store refused a write', () =>
        vectors.upsert(
          indexName,
          batch.map(({ document }, position) => ({
            id: document.id,
            vector: made[position] ?? [],
            text: textOf(document),
            metadata: { recordKind: document.recordKind, claimKind: document.claimKind },
          })),
        ),
      )
      // Saved per batch, after its vectors: a run cut short embeds again only what it had not kept.
      for (const { document, hash } of batch) records.set(document.id, hash)
      save(records)
    }
    indexed = state
    return gone.length + changed.length
  }

  /** One at a time, so two searches do not embed the same record twice. */
  const refresh = (): Promise<number> => {
    const next = last.then(sync)
    last = next.catch(() => undefined)
    return next
  }

  return {
    refresh,
    search: async (query, searchOptions = {}) => {
      const limit = bounded('limit', searchOptions.limit ?? DEFAULT_LIMIT, 1, MAX_LIMIT)
      if (query.trim() === '') return []
      await refresh()
      const [vector = []] = await vectorsOf(embed, [query])
      const matches = await failingAs('the vector store refused a query', () =>
        vectors.query(indexName, {
          vector,
          // A replaced claim and its replacement can both match and answer as one hit.
          limit: limit * 3 + 10,
          filter: {
            recordKind: kindsOf(searchOptions),
            ...(searchOptions.claimKinds === undefined
              ? {}
              : { claimKind: searchOptions.claimKinds }),
          },
        }),
      )
      const close = matches.filter(({ score }) => score >= minScore)
      return hitsOf(store.snapshot(), close, searchOptions.lifecycle ?? 'current').slice(0, limit)
    },
  }
}

const kindsOf = ({
  recordKinds,
  claimKinds,
}: KnowledgeSearchOptions): readonly KnowledgeRecordKind[] =>
  recordKinds ?? (claimKinds === undefined ? KNOWLEDGE_RECORD_KINDS : ['fact'])

/** The records `matches` name, as `state` has them now. */
function hitsOf(
  state: KnowledgeState,
  matches: readonly { readonly id: string; readonly score: number }[],
  lifecycle: 'current' | 'all',
): KnowledgeSemanticHit[] {
  const documents = new Map(documentsOf(state).map((document) => [document.id, document]))
  const hits = new Map<string, KnowledgeSemanticHit>()
  for (const { id, score } of matches) {
    const found = documents.get(id)
    if (found === undefined) continue
    const replaced = lifecycle === 'current' && found.state === 'replaced'
    const standing = replaced ? documents.get(currentReplacement(state, id)?.id ?? '') : found
    if (standing === undefined || hits.has(standing.id)) continue
    hits.set(standing.id, {
      recordKind: standing.recordKind,
      id: standing.id,
      entityId: standing.entityId,
      title: standing.title,
      body: standing.body,
      snippet: beginningOf(standing.body),
      score,
      state: standing.state,
      ...(replaced ? { via: id } : {}),
    })
  }
  return [...hits.values()]
}

/** Other names help to find an entity, and would only blur a claim about it. */
const textOf = ({ recordKind, title, aliases, body }: IndexedDocument): string =>
  recordKind === 'entity' ? `${title} (${body}) ${aliases}`.trim() : `${title}: ${body}`

async function vectorsOf(
  embed: CreateKnowledgeSemanticIndexOptions['embed'],
  texts: readonly string[],
): Promise<readonly (readonly number[])[]> {
  const made = await failingAs('the embedding model failed', () => embed(texts))
  if (made.length !== texts.length) {
    throw new KnowledgeEmbeddingError(
      `embed returned ${String(made.length)} vectors for ${String(texts.length)} texts`,
    )
  }
  return made
}

async function failingAs<T>(detail: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw new KnowledgeEmbeddingError(detail, { cause: error })
  }
}

/** What is already in the vector store; nothing when `file` is new or is about another index. */
function readEmbedded(file: string, indexName: string): Map<string, string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file the caller chose
  if (!existsSync(file)) return new Map()
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the file the caller chose
  const held = EmbeddedFile.parse(JSON.parse(readFileSync(file, 'utf8')))
  return new Map(held.indexName === indexName ? Object.entries(held.records) : [])
}

/** How much a hit's place counts: the usual constant of reciprocal rank fusion. */
const RANK_OFFSET = 60

/** Two ranked lists as one: a record high in either is high, and one in both is higher. */
export function fuseHits<T extends { readonly id: string }>(
  first: readonly T[],
  second: readonly T[],
): T[] {
  const ranked = new Map<string, { hit: T; weight: number }>()
  for (const list of [first, second]) {
    for (const [place, hit] of list.entries()) {
      const weight = 1 / (RANK_OFFSET + place + 1)
      const held = ranked.get(hit.id)
      ranked.set(hit.id, { hit: held?.hit ?? hit, weight: (held?.weight ?? 0) + weight })
    }
  }
  return [...ranked.values()].sort((a, b) => b.weight - a.weight).map(({ hit }) => hit)
}
