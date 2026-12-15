import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeIndex } from '../../src/knowledge/knowledge-index.js'
import {
  createKnowledgeSemanticIndex,
  KnowledgeEmbeddingError,
  type CreateKnowledgeSemanticIndexOptions,
  type KnowledgeSemanticIndex,
  type KnowledgeVectors,
} from '../../src/knowledge/knowledge-semantic-index.js'
import { createSharedKnowledge } from '../../src/knowledge/knowledge-shared.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools } from '../../src/knowledge/knowledge-tools.js'

let directory: string
let store: KnowledgeStore
let vectors: ReturnType<typeof memoryVectors>
let embedded: string[]

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-semantic-'))
  store = createKnowledgeStore(join(directory, 'knowledge.json'))
  vectors = memoryVectors()
  embedded = []
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const said = { kind: 'conversation' as const, conversationId: 'c-1', excerpt: 'said so' }

/** Each topic is one dimension, so texts on a topic are close whatever words they use. */
const TOPICS = [/car|vehicle|automobile/i, /coffee|espresso/i, /office|headquarters/i]

const embed = (texts: readonly string[]): Promise<number[][]> => {
  embedded.push(...texts)
  return Promise.resolve(texts.map((text) => TOPICS.map((topic) => (topic.test(text) ? 1 : 0.01))))
}

function memoryVectors(): KnowledgeVectors & { readonly ids: () => string[] } {
  const held = new Map<string, { vector: readonly number[]; metadata: Record<string, string> }>()
  const key = (index: string, id: string): string => `${index}/${id}`
  return {
    ids: () => [...held.keys()],
    upsert: (index, records) => {
      for (const { id, vector, metadata } of records) held.set(key(index, id), { vector, metadata })
      return Promise.resolve()
    },
    delete: (index, ids) => {
      for (const id of ids) held.delete(key(index, id))
      return Promise.resolve()
    },
    query: (index, { vector, limit, filter }) =>
      Promise.resolve(
        [...held]
          .filter(([id]) => id.startsWith(`${index}/`))
          .filter(([, { metadata }]) =>
            Object.entries(filter).every(([name, allowed]) =>
              allowed.includes(metadata[name] ?? ''),
            ),
          )
          .map(([id, record]) => ({
            id: id.slice(index.length + 1),
            score: cosine(vector, record.vector),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, limit),
      ),
  }
}

function cosine(a: readonly number[], b: readonly number[]): number {
  const dot = a.reduce((sum, value, at) => sum + value * (b[at] ?? 0), 0)
  return dot / (Math.hypot(...a) * Math.hypot(...b))
}

const open = (options: Partial<CreateKnowledgeSemanticIndexOptions> = {}): KnowledgeSemanticIndex =>
  createKnowledgeSemanticIndex({
    store,
    vectors,
    embed,
    indexName: 'model-a',
    file: join(directory, 'embedded.json'),
    minScore: 0.9,
    ...options,
  })

const fact = async (name: string, statement: string, replacesFactId?: string): Promise<string> =>
  (
    await store.recordFact({
      entity: { name, kind: 'concept' },
      statement,
      source: said,
      ...(replacesFactId === undefined ? {} : { supersedes: replacesFactId }),
    })
  ).fact.id

describe('search by meaning over the knowledge store', () => {
  it('finds a claim that shares no word with the query', async () => {
    const id = await fact('Garage', 'The company car is being repaired')
    await fact('Ana', 'Ana drinks coffee without sugar')

    const hits = await open().search('automobile')

    expect(hits.map((hit) => [hit.id, hit.snippet])).toEqual([
      [id, 'The company car is being repaired'],
    ])
  })

  it('embeds a record once, also after a restart, and again when it changes', async () => {
    await fact('Garage', 'The company car is being repaired')
    await open().refresh()
    embedded = []

    expect(await open().refresh()).toBe(0)
    expect(embedded).toEqual([])

    await fact('Ana', 'Ana drinks coffee without sugar')
    await open().refresh()
    expect(embedded).toEqual(['Ana (concept)', 'Ana: Ana drinks coffee without sugar'])
  })

  it('embeds everything again under another index name', async () => {
    await fact('Garage', 'The company car is being repaired')
    await open().refresh()
    embedded = []

    await open({ indexName: 'model-b' }).refresh()

    expect(embedded).toHaveLength(2)
  })

  it('removes the vector of a withdrawn claim', async () => {
    const id = await fact('Garage', 'The company car is being repaired')
    const index = open()
    await index.refresh()
    expect(vectors.ids()).toContain(`model-a/${id}`)

    await store.withdraw(id, 'it was a mistake')

    expect(await index.search('automobile')).toEqual([])
    expect(vectors.ids()).not.toContain(`model-a/${id}`)
  })

  it('answers with the claim that replaced the one whose meaning matched', async () => {
    const old = await fact('Garage', 'The company car is being repaired')
    const current = await fact('Garage', 'It came back on Monday', old)

    const index = open()
    expect((await index.search('automobile')).map(({ id, via }) => ({ id, via }))).toEqual([
      { id: current, via: old },
    ])
    const all = await index.search('automobile', { lifecycle: 'all' })
    expect(all.map(({ id, state }) => ({ id, state }))).toEqual([{ id: old, state: 'replaced' }])
  })

  it('returns nothing a role may not read, even from a vector made for another role', async () => {
    const id = await fact('Garage', 'The company car is being repaired')
    await open().refresh()
    const shared = createSharedKnowledge({
      scopes: { team: store },
      principals: { guest: { team: { entity: 'read' } } },
    })
    const kept: KnowledgeVectors = { ...vectors, delete: () => Promise.resolve() }

    const guest = open({ store: shared.open('guest', 'team'), vectors: kept })

    expect(vectors.ids()).toContain(`model-a/${id}`)
    expect(await guest.search('automobile')).toEqual([])
  })

  it('embeds a record once for two searches at the same time', async () => {
    await fact('Garage', 'The company car is being repaired')
    const index = open()

    await Promise.all([index.search('automobile'), index.search('vehicle')])

    expect(embedded.filter((text) => text.startsWith('Garage: '))).toHaveLength(1)
  })

  it('embeds again what the vector store did not keep', async () => {
    const id = await fact('Garage', 'The company car is being repaired')
    let refuse = true
    const flaky: KnowledgeVectors = {
      ...vectors,
      upsert: (index, records) =>
        refuse ? Promise.reject(new Error('disk full')) : vectors.upsert(index, records),
    }
    const index = open({ vectors: flaky })
    await expect(index.search('automobile')).rejects.toThrow(KnowledgeEmbeddingError)

    refuse = false

    expect((await index.search('automobile')).map((hit) => hit.id)).toEqual([id])
  })

  it('rejects when the model returns fewer vectors than texts', async () => {
    await fact('Garage', 'The company car is being repaired')

    await expect(open({ embed: () => Promise.resolve([]) }).search('automobile')).rejects.toThrow(
      'embed returned 0 vectors for 2 texts',
    )
  })
})

describe('knowledge_search with search by meaning', () => {
  const searchWith = async (
    semantic: KnowledgeSemanticIndex,
    input: Record<string, unknown>,
  ): Promise<{ semanticError?: string; hits: { id: string }[] }> => {
    const index = createKnowledgeIndex({ store, file: ':memory:' })
    try {
      const tool = createKnowledgeTools({ store, index, semantic }).find(
        ({ name }) => name === 'knowledge_search',
      )
      if (tool === undefined) throw new Error('no knowledge_search tool')
      return JSON.parse(String(await tool.handler(input))) as {
        semanticError?: string
        hits: { id: string }[]
      }
    } finally {
      index.close()
    }
  }

  it('puts a claim found by words and by meaning before one found by meaning alone', async () => {
    const meaning = await fact('Garage', 'The company car is being repaired')
    const both = await fact('Fleet', 'Every vehicle has insurance')
    const filter = { record_kinds: ['fact'] }

    const { hits } = await searchWith(open(), { query: 'vehicle', ...filter })
    expect(hits.map(({ id }) => id)).toEqual([both, meaning])

    const second = await searchWith(open(), { query: 'vehicle', ...filter, limit: 1, offset: 1 })
    expect(second.hits.map(({ id }) => id)).toEqual([meaning])
  })

  it('answers by words, and says so, when the embedding model is down', async () => {
    const id = await fact('Fleet', 'Every vehicle has insurance')
    const down = open({ embed: () => Promise.reject(new Error('503')) })

    const answer = await searchWith(down, { query: 'insurance' })

    expect(answer.hits.map((hit) => hit.id)).toEqual([id])
    expect(answer.semanticError).toContain('the embedding model failed')
  })

  it('is refused without the search by words it adds to', () => {
    expect(() => createKnowledgeTools({ store, semantic: open() })).toThrow('give index too')
  })
})
