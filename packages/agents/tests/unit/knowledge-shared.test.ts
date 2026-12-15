import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeIndex } from '../../src/knowledge/knowledge-index.js'
import {
  createSharedKnowledge,
  type KnowledgeRole,
  type SharedKnowledge,
} from '../../src/knowledge/knowledge-shared.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools } from '../../src/knowledge/knowledge-tools.js'
import type { KnowledgeSource } from '../../src/knowledge/knowledge-types.js'

const said: KnowledgeSource = { kind: 'conversation', conversationId: 'c-1' }
const denied = { code: 'KNOWLEDGE_ACCESS_DENIED' }

let directory: string
let company: KnowledgeStore
let payroll: KnowledgeStore
let acme: string
let salary: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-shared-'))
  company = createKnowledgeStore(join(directory, 'company', 'knowledge.json'))
  payroll = createKnowledgeStore(join(directory, 'payroll', 'knowledge.json'))
  const entity = { name: 'Acme', kind: 'organization' }
  const recorded = await company.recordFact({
    entity,
    statement: 'Acme is in Lisbon.',
    source: said,
  })
  acme = recorded.entity.id
  await company.recordCommitment({
    entity,
    direction: 'owed-by-owner',
    description: 'Send Acme the contract.',
    source: said,
  })
  salary = (await payroll.recordFact({ entity, statement: 'Ana earns 10.', source: said })).fact.id
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function shared(role: KnowledgeRole): SharedKnowledge {
  return createSharedKnowledge({
    scopes: { company, payroll },
    principals: { ana: { company: role } },
  })
}
const asAna = (role: KnowledgeRole): KnowledgeStore => shared(role).open('ana', 'company')
const fact = (name: string) => ({ entity: { name }, statement: 'Acme hires.', source: said })

describe('createSharedKnowledge', () => {
  it('does not let a principal without a role in a scope read its pages', () => {
    const knowledge = shared('editor')

    expect(knowledge.scopesOf('ana')).toEqual(['company'])
    expect(() => knowledge.open('ana', 'payroll')).toThrow(expect.objectContaining(denied))
    expect(() => knowledge.open('bob', 'company')).toThrow(expect.objectContaining(denied))
    expect(() => knowledge.open('constructor', 'company')).toThrow(expect.objectContaining(denied))
    expect(knowledge.open('ana', 'company').entity(salary)).toBeUndefined()
  })

  it('lets a reader read everything and write nothing', async () => {
    const view = asAna('reader')

    expect(view.profile(acme)).toEqual(company.profile(acme))
    await expect(view.recordFact(fact('Acme'))).rejects.toMatchObject(denied)
    await expect(
      view.merge({ survivorId: acme, absorbedId: acme, reason: 'r' }),
    ).rejects.toMatchObject(denied)
    await expect(view.restore('abc')).rejects.toMatchObject(denied)
    expect(company.profile(acme).facts).toHaveLength(1)
  })

  it('lets an editor write, through the tools an agent has', async () => {
    const tools = createKnowledgeTools({ store: asAna('editor'), conversationId: () => 'c-2' })
    const record = tools.find((tool) => tool.name === 'knowledge_record_fact')

    const answer = await record?.handler({ entity: 'Acme', statement: 'Acme hires.' }, {} as never)

    expect(JSON.parse(String(answer))).toMatchObject({ ok: true })
    expect(company.profile(acme).facts).toHaveLength(2)
  })

  it('hides a kind of record from every answer, the search included', () => {
    const view = asAna({ commitment: 'read' })
    const index = createKnowledgeIndex({ store: view, file: ':memory:' })

    expect(view.profile(acme).facts).toEqual([])
    expect(view.profile(acme).openCommitments).toHaveLength(1)
    expect(view.timeline(acme).entries.map(({ type }) => type)).toEqual([
      'entity_created',
      'commitment_recorded',
    ])
    expect(view.activity().some(({ type }) => type === 'fact_recorded')).toBe(false)
    expect(index.search('Lisbon').hits).toEqual([])
    expect(index.search('contract').hits).toHaveLength(1)
    index.close()
  })

  it('does not read the history of a record it hides', async () => {
    const [hidden] = company.profile(acme).facts

    await expect(asAna({}).history(hidden?.id ?? '')).rejects.toMatchObject({
      code: 'KNOWLEDGE_NOT_FOUND',
    })
    await expect(asAna({ fact: 'read' }).withdraw(hidden?.id ?? '', 'r')).rejects.toMatchObject(
      denied,
    )
    await expect(
      asAna({ commitment: 'write' }).withdraw(hidden?.id ?? '', 'r'),
    ).rejects.toMatchObject({
      code: 'KNOWLEDGE_NOT_FOUND',
    })
  })

  it('writes facts only about entities that exist when it may not write entities', async () => {
    const view = asAna({ fact: 'write' })

    const recorded = await view.recordFact(fact('acme'))

    expect(recorded.entity.id).toBe(acme)
    await expect(view.recordFact(fact('Initech'))).rejects.toMatchObject(denied)
    await expect(
      view.recordFact({ ...fact('Acme'), entity: { name: 'Acme', aliases: ['ACM'] } }),
    ).rejects.toMatchObject(denied)
    expect(company.entities()).toHaveLength(1)
  })

  it('checks a version against what the principal cannot see too', async () => {
    const view = asAna({ commitment: 'write' })
    const { version } = view.profile(acme)
    await company.recordFact(fact('Acme'))
    const commitment = {
      entity: { id: acme },
      direction: 'owed-to-owner' as const,
      description: 'Pay.',
      source: said,
    }

    await expect(
      view.recordCommitment({ ...commitment, expectedVersion: version }),
    ).rejects.toMatchObject({ code: 'KNOWLEDGE_CONFLICT' })
    await view.recordCommitment({ ...commitment, expectedVersion: view.profile(acme).version })

    expect(view.openCommitments()).toHaveLength(2)
  })

  it('refuses a role in a scope that does not exist', () => {
    expect(() =>
      createSharedKnowledge({ scopes: { company }, principals: { ana: { sales: 'reader' } } }),
    ).toThrow('ana has a role in sales, which is not a scope')
  })
})
