import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import {
  KnowledgeConflictError,
  type KnowledgeSource,
} from '../../src/knowledge/knowledge-types.js'

const said: KnowledgeSource = { kind: 'conversation', conversationId: 'c-1' }

let directory: string
let file: string
let store: KnowledgeStore
let clock: number

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-versions-'))
  file = join(directory, 'knowledge.json')
  clock = 1_000
  store = createKnowledgeStore(file, { now: () => clock })
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const about = (name: string, statement = `${name} is a person.`) => ({
  entity: { name, kind: 'person' },
  statement,
  source: said,
})

describe('a write with an expected version', () => {
  it('rejects a fact write whose expected version is stale', async () => {
    const { entity } = await store.recordFact(about('Ana'))
    const { version } = store.profile(entity.id)
    // Another process writes in between.
    await createKnowledgeStore(file).recordFact(about('Ana', 'Ana moved to Porto.'))

    const write = store.recordFact({
      ...about('Ana', 'Ana is in Lisbon.'),
      expectedVersion: version,
    })

    await expect(write).rejects.toBeInstanceOf(KnowledgeConflictError)
    expect(store.profile(entity.id).facts.map((fact) => fact.statement)).toEqual([
      'Ana is a person.',
      'Ana moved to Porto.',
    ])
  })

  it('writes when nothing about the entity changed, whatever else did', async () => {
    const { entity } = await store.recordFact(about('Ana'))
    const { version } = store.profile(entity.id)
    await store.recordFact(about('Bia'))

    await store.recordFact({ ...about('Ana', 'Ana runs.'), expectedVersion: version })

    expect(store.profile(entity.id).facts).toHaveLength(2)
  })

  it('keeps the version across a reload, and moves it with each kind of write', async () => {
    const { entity, fact } = await store.recordFact(about('Ana'))
    const versions = [store.profile(entity.id).version]
    expect(createKnowledgeStore(file).profile(entity.id).version).toBe(versions[0])
    const owed = { direction: 'owed-by-owner' as const, description: 'Call.', source: said }

    const { commitment } = await store.recordCommitment({ entity: { id: entity.id }, ...owed })
    versions.push(store.profile(entity.id).version)
    await store.completeCommitment(commitment.id)
    versions.push(store.profile(entity.id).version)
    await store.withdraw(fact.id, 'wrong')
    versions.push(store.profile(entity.id).version)

    expect(new Set(versions).size).toBe(4)
  })

  it('refuses every other stale write about the entity', async () => {
    const ana = await store.recordFact(about('Ana'))
    const bia = await store.recordFact(about('Bia'))
    const entity = { id: ana.entity.id }
    const other = { id: bia.entity.id }
    const stale = { expectedVersion: 'stale' }
    const { commitment } = await store.recordCommitment({
      entity,
      direction: 'owed-by-owner',
      description: 'Call.',
      source: said,
    })
    const before = JSON.stringify([...store.snapshot().facts, ...store.snapshot().entities])

    const writes = [
      store.recordCommitment({ ...commitment, entity, ...stale }),
      store.completeCommitment(commitment.id, stale),
      store.recordRelationship({
        from: entity,
        to: other,
        label: 'reports_to',
        source: said,
        ...stale,
      }),
      store.withdraw(ana.fact.id, 'wrong', stale),
      store.merge({ survivorId: entity.id, absorbedId: other.id, reason: 'same', ...stale }),
    ]

    for (const result of await Promise.allSettled(writes)) {
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'KNOWLEDGE_CONFLICT' } })
    }
    await expect(store.recordFact({ ...about('Caio'), ...stale })).rejects.toThrow('does not have')
    expect(JSON.stringify([...store.snapshot().facts, ...store.snapshot().entities])).toBe(before)
  })
})

describe('activity', () => {
  it('lists what happened in the whole store in order, and reads on from a cursor', async () => {
    await store.recordFact(about('Ana'))
    clock = 2_000
    const { fact } = await store.recordFact(about('Bia'))
    const first = store.activity({ limit: 2 })
    clock = 3_000
    await store.withdraw(fact.id, 'wrong')

    const rest = store.activity({ after: first.at(-1)?.cursor })

    expect(first.map(({ type, at }) => [type, at])).toEqual([
      ['entity_created', 1_000],
      ['fact_recorded', 1_000],
    ])
    expect(rest.map(({ type, at }) => [type, at])).toEqual([
      ['entity_created', 2_000],
      ['fact_recorded', 2_000],
      ['fact_withdrawn', 3_000],
    ])
    expect(store.activity({ since: 3_000 })).toHaveLength(1)
    expect(store.activity({ after: rest.at(-1)?.cursor })).toEqual([])
  })

  it('refuses a limit it would not honor', () => {
    expect(() => store.activity({ limit: 0 })).toThrow('limit must be an integer from 1 to 500')
  })
})
