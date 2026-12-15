import { statSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createKnowledgeIndex,
  KnowledgeSearchUnavailableError,
  type KnowledgeIndex,
} from '../../src/knowledge/knowledge-index.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools } from '../../src/knowledge/knowledge-tools.js'

let directory: string
let store: KnowledgeStore
let index: KnowledgeIndex

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-index-'))
  store = createKnowledgeStore(join(directory, 'knowledge.json'))
  index = createKnowledgeIndex({ store, file: join(directory, 'knowledge.index.sqlite') })
})

afterEach(async () => {
  index.close()
  await rm(directory, { recursive: true, force: true })
})

const said = { kind: 'conversation' as const, conversationId: 'c-1', excerpt: 'said so' }

/** A mixed Portuguese and English corpus: [entity, statement]. */
const CORPUS: readonly (readonly [string, string])[] = [
  ['Billing service', 'We chose Postgres over SQLite for the billing service'],
  ['Ana Souza', 'Ana prefere reuniões de manhã, antes das dez'],
  ['Lisbon move', 'Decidimos mudar o escritório para Lisboa em março'],
  ['Teodora', 'Teodora works at Initech as head of procurement'],
  ['Deploy', 'Deploying the website happens every Friday'],
  ['Carro', 'O carro da empresa está na oficina até quinta-feira'],
  ['Cartão', 'Carla perdeu o cartão corporativo'],
  ['Viagens', 'A política de viagens exige aprovação do gestor'],
  ['Pagamentos', 'Os pagamentos atrasados serão cobrados com juros'],
  ['Contratação', 'Vamos contratar dois engenheiros em janeiro'],
  ['Contrato', 'O contrato com a gráfica vence em junho'],
  ['Running', 'Paulo is running the half marathon'],
  ['Runner', 'The CI runner is slow on arm64'],
  ['Café', 'Ana gosta de café sem açúcar'],
]

async function seedCorpus(): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const [name, statement] of CORPUS) {
    const { fact } = await store.recordFact({
      entity: { name, kind: 'concept' },
      statement,
      source: said,
    })
    ids.set(name, fact.id)
  }
  return ids
}

describe('the knowledge search index', () => {
  it.each([
    ['postgres billing', 'Billing service'],
    ['reunioes', 'Ana Souza'],
    ['escritorio lisboa', 'Lisbon move'],
    ['procurement', 'Teodora'],
    ['cartao', 'Cartão'],
    ['contrato', 'Contrato'],
    ['run', 'Running'],
    ['runner', 'Runner'],
    ['cafe', 'Café'],
  ])('finds the record %j is about in its top three', async (query, expected) => {
    const ids = await seedCorpus()

    const top = index
      .search(query, { recordKinds: ['fact'] })
      .hits.slice(0, 3)
      .map((hit) => hit.id)

    expect(top).toContain(ids.get(expected))
  })

  it('searches any word when no record has every word, leaving common words out', async () => {
    await seedCorpus()

    const result = index.search('what did we decide about postgres for the database', {
      recordKinds: ['fact'],
    })

    expect(result.queryMode).toBe('any')
    expect(result.hits[0]?.body).toMatch(/Postgres over SQLite/)
  })

  it('answers old wording with the claim that replaced it', async () => {
    const { fact, entity } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: said,
    })
    const { fact: current } = await store.recordFact({
      entity: { id: entity.id },
      statement: 'Ana works at Initech.',
      source: said,
      supersedes: fact.id,
    })

    const hits = index.search('Acme', { recordKinds: ['fact'] }).hits

    expect(hits).toEqual([
      expect.objectContaining({ id: current.id, via: fact.id, state: 'current' }),
    ])
    expect(index.search('Acme', { recordKinds: ['fact'], lifecycle: 'all' }).hits).toEqual([
      expect.objectContaining({ id: fact.id, state: 'replaced' }),
    ])
  })

  it('never returns a withdrawn claim', async () => {
    const { fact } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana is allergic to peanuts.',
      source: said,
    })
    expect(index.search('peanuts').hits).toHaveLength(1)

    await store.withdraw(fact.id, 'It was her sister.')

    expect(index.search('peanuts').hits).toEqual([])
    expect(index.search('peanuts', { lifecycle: 'all' }).hits).toEqual([])
  })

  it('filters by record and claim kind and pages through the hits', async () => {
    await store.recordFact({
      entity: { name: 'Billing', kind: 'project' },
      statement: 'Billing uses Postgres.',
      claimKind: 'decision',
      source: said,
    })
    await store.recordFact({
      entity: { name: 'Billing', kind: 'project' },
      statement: 'Billing runs Postgres on Fridays.',
      source: said,
    })
    await store.recordCommitment({
      entity: { name: 'Billing', kind: 'project' },
      direction: 'owed-by-owner',
      description: 'Upgrade Postgres in billing.',
      source: said,
    })

    expect(index.search('postgres', { claimKinds: ['decision'] }).hits.map((h) => h.body)).toEqual([
      'Billing uses Postgres.',
    ])
    expect(index.search('postgres', { recordKinds: ['commitment'] }).hits).toHaveLength(1)
    const first = index.search('postgres', { limit: 1 }).hits
    const second = index.search('postgres', { limit: 1, offset: 1 }).hits
    expect(first).toHaveLength(1)
    expect(second[0]?.id).not.toBe(first[0]?.id)
    expect(() => index.search('postgres', { limit: 51 })).toThrow(
      /limit must be an integer from 1 to 50/,
    )
  })

  it('counts where the query words hit, so recall can judge relevance', async () => {
    await store.recordFact({
      entity: { name: 'Billing service', kind: 'project' },
      statement: 'It runs Postgres.',
      source: said,
    })

    const [hit] = index.search('billing', { recordKinds: ['fact'] }).hits

    expect(hit?.matched).toEqual({ title: 1, aliases: 0, body: 0 })
  })

  it('keeps the index file private to its owner', () => {
    expect(statSync(join(directory, 'knowledge.index.sqlite')).mode & 0o777).toBe(0o600)
  })

  it('creates the directory of its file when the store has written nothing yet', () => {
    const file = join(directory, 'not-yet', 'knowledge.index.sqlite')

    createKnowledgeIndex({ store, file }).close()

    expect(statSync(file).isFile()).toBe(true)
  })

  it('refuses to open without the driver, with a typed error', () => {
    const open = () =>
      createKnowledgeIndex({
        store,
        file: ':memory:',
        loadDriver: () => {
          throw new Error('Cannot find module better-sqlite3')
        },
      })

    expect(open).toThrow(KnowledgeSearchUnavailableError)
    expect(open).toThrow(/install it beside loopzero-agents/)
  })

  it('gives the agent a search tool only with an index', async () => {
    await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana likes tea.',
      source: said,
    })
    const tool = createKnowledgeTools({ store, index }).find((t) => t.name === 'knowledge_search')

    const answer = JSON.parse(String(await tool?.handler({ query: 'tea' }, {}))) as Record<
      string,
      unknown
    >

    expect(answer).toMatchObject({
      ok: true,
      queryMode: 'all',
      hits: [{ recordKind: 'fact', snippet: 'Ana likes tea.' }],
    })
  })
})

describe('a search hit', () => {
  const filler = (word: string) =>
    Array.from({ length: 60 }, (_, n) => `${word}${String(n)}`).join(' ')

  it('has the words around the match and not the whole body', async () => {
    const statement = `${filler('before')} the boiler leaks ${filler('after')}`
    await store.recordFact({ entity: { name: 'House' }, statement, source: said })

    const [hit] = index.search('boiler').hits

    expect(hit?.snippet).toContain('the boiler leaks')
    expect(hit?.snippet.split(' ').length).toBeLessThanOrEqual(32)
    expect(hit?.snippet).not.toContain('before0 ')
  })

  it('gives an agent the snippet, through the tool', async () => {
    const statement = `${filler('before')} the boiler leaks ${filler('after')}`
    await store.recordFact({ entity: { name: 'House' }, statement, source: said })
    const tools = createKnowledgeTools({ store, index, conversationId: () => 'c-1' })
    const tool = tools.find(({ name }) => name === 'knowledge_search')

    const answer = String(await tool?.handler({ query: 'boiler' }, {} as never))

    expect(JSON.parse(answer).hits[0].snippet).toContain('the boiler leaks')
    expect(answer).not.toContain('before0 ')
  })

  it('has the beginning of the claim that replaced the one found', async () => {
    const entity = { name: 'House' }
    const old = await store.recordFact({ entity, statement: 'The boiler is old', source: said })
    const statement = filler('new')
    await store.recordFact({ entity, statement, source: said, supersedes: old.fact.id })

    const [hit] = index.search('boiler').hits

    expect(hit?.via).toBe(old.fact.id)
    expect(hit?.snippet.startsWith('new0 new1')).toBe(true)
    expect(hit?.snippet.endsWith('new31…')).toBe(true)
  })
})
