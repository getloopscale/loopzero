import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import {
  KnowledgeConflictError,
  KnowledgeInputError,
  KnowledgeNotFoundError,
  KnowledgeStoreError,
  type KnowledgeSource,
} from '../../src/knowledge/knowledge-types.js'

let dir: string
let file: string
let clock: number

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'knowledge-store-'))
  file = join(dir, 'state', 'knowledge.json')
  clock = 1_000
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const said: KnowledgeSource = {
  kind: 'conversation',
  conversationId: 'chat-1',
  excerpt: 'Ana works at Acme',
}

function open() {
  return createKnowledgeStore(file, { now: () => clock })
}

describe('createKnowledgeStore', () => {
  it('reads an absent file as an empty store', () => {
    expect(open().entities()).toEqual([])
  })

  it('records a fact with its source and time, creating the entity', async () => {
    const store = open()

    const { entity, fact, entityCreated } = await store.recordFact({
      entity: { name: 'Ana Souza', kind: 'person', aliases: ['Aninha'] },
      statement: 'Ana works at Acme.',
      source: said,
    })

    expect(entityCreated).toBe(true)
    expect(entity).toMatchObject({
      kind: 'person',
      name: 'Ana Souza',
      aliases: ['Aninha'],
      createdAt: 1_000,
    })
    expect(fact).toMatchObject({
      entityId: entity.id,
      statement: 'Ana works at Acme.',
      source: said,
      recordedAt: 1_000,
    })
  })

  it('finds an entity by an alias, ignoring case and accents, and records onto it', async () => {
    const store = open()
    const { entity } = await store.recordFact({
      entity: { name: 'Jos\u00e9', kind: 'person', aliases: ['Z\u00e9'] },
      statement: 'Likes tea.',
      source: said,
    })

    const second = await store.recordFact({
      entity: { name: 'ze' },
      statement: 'Lives in Lisbon.',
      source: said,
    })

    expect(store.findEntities('JOSE').map((e) => e.id)).toEqual([entity.id])
    expect(second.entityCreated).toBe(false)
    expect(second.entity.id).toBe(entity.id)
    expect(store.profile(entity.id).facts.map((f) => f.statement)).toEqual([
      'Likes tea.',
      'Lives in Lisbon.',
    ])
  })

  it('keeps a replaced fact in the file but shows only the current one', async () => {
    const store = open()
    const old = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana lives in Porto.',
      source: said,
    })
    clock = 2_000

    const updated = await store.recordFact({
      entity: { id: old.entity.id },
      statement: 'Ana lives in Lisbon.',
      source: said,
      supersedes: old.fact.id,
    })

    expect(store.profile(old.entity.id).facts.map((f) => f.statement)).toEqual([
      'Ana lives in Lisbon.',
    ])
    const saved = JSON.parse(await readFile(file, 'utf8')) as {
      facts: { id: string; supersededBy?: string; supersededAt?: number }[]
    }
    expect(saved.facts.find((f) => f.id === old.fact.id)).toMatchObject({
      supersededBy: updated.fact.id,
      supersededAt: 2_000,
    })
  })

  it('refuses to replace a fact twice or a fact about another entity', async () => {
    const store = open()
    const ana = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'A.',
      source: said,
    })
    const bia = await store.recordFact({
      entity: { name: 'Bia', kind: 'person' },
      statement: 'B.',
      source: said,
    })
    await store.recordFact({
      entity: { id: ana.entity.id },
      statement: 'A2.',
      source: said,
      supersedes: ana.fact.id,
    })

    await expect(
      store.recordFact({
        entity: { id: ana.entity.id },
        statement: 'A3.',
        source: said,
        supersedes: ana.fact.id,
      }),
    ).rejects.toThrow(/already replaced/)
    await expect(
      store.recordFact({
        entity: { id: ana.entity.id },
        statement: 'X.',
        source: said,
        supersedes: bia.fact.id,
      }),
    ).rejects.toBeInstanceOf(KnowledgeConflictError)
  })

  it('refuses a name that answers to two entities of different kinds unless the kind is given', async () => {
    const store = open()
    await store.recordFact({
      entity: { name: 'Mercury', kind: 'person' },
      statement: 'A singer.',
      source: said,
    })
    await store.recordFact({
      entity: { name: 'Mercury', kind: 'project' },
      statement: 'A NASA program.',
      source: said,
    })

    await expect(
      store.recordFact({ entity: { name: 'mercury' }, statement: 'Ambiguous.', source: said }),
    ).rejects.toBeInstanceOf(KnowledgeConflictError)
    await expect(
      store.recordFact({
        entity: { name: 'mercury', kind: 'project' },
        statement: 'Ran 1958-1963.',
        source: said,
      }),
    ).resolves.toMatchObject({ entityCreated: false })
  })

  it('refuses an empty statement, a source without its origin and a date that is not a calendar day', async () => {
    const store = open()

    await expect(
      store.recordFact({ entity: { name: 'Ana' }, statement: ' ', source: said }),
    ).rejects.toBeInstanceOf(KnowledgeInputError)
    await expect(
      store.recordFact({
        entity: { name: 'Ana' },
        statement: 'S.',
        source: { kind: 'conversation', conversationId: '' },
      }),
    ).rejects.toThrow(/conversationId is empty/)
    await expect(
      store.recordFact({
        entity: { name: 'Ana' },
        statement: 'S.',
        source: { kind: 'url', url: 'file:///etc/passwd' },
      }),
    ).rejects.toThrow(/must be http/)
    await expect(
      store.recordCommitment({
        entity: { name: 'Ana' },
        direction: 'owed-by-owner',
        description: 'D.',
        dueDate: '2026-02-30',
        source: said,
      }),
    ).rejects.toThrow(/calendar date/)
    expect(store.entities()).toEqual([])
  })

  it('lists open commitments by due date, undated last, and filters by entity and direction', async () => {
    const store = open()
    const ana = await store.recordCommitment({
      entity: { name: 'Ana', kind: 'person' },
      direction: 'owed-by-owner',
      description: 'Send the slides.',
      source: said,
    })
    await store.recordCommitment({
      entity: { name: 'Bia', kind: 'person' },
      direction: 'owed-to-owner',
      description: 'Return the book.',
      dueDate: '2026-12-20',
      source: said,
    })
    await store.recordCommitment({
      entity: { name: 'Ana' },
      direction: 'owed-by-owner',
      description: 'Call back.',
      dueDate: '2026-12-05',
      source: said,
    })

    expect(store.openCommitments().map((c) => c.description)).toEqual([
      'Call back.',
      'Return the book.',
      'Send the slides.',
    ])
    expect(store.openCommitments({ entityId: ana.entity.id }).map((c) => c.description)).toEqual([
      'Call back.',
      'Send the slides.',
    ])
    expect(store.openCommitments({ direction: 'owed-to-owner' }).map((c) => c.description)).toEqual(
      ['Return the book.'],
    )
  })

  it('marks a commitment done once, with its note and time, and refuses an unknown id', async () => {
    const store = open()
    const { commitment } = await store.recordCommitment({
      entity: { name: 'Ana' },
      direction: 'owed-by-owner',
      description: 'Send the slides.',
      source: said,
    })
    clock = 5_000

    const done = await store.completeCommitment(commitment.id, { note: 'Sent by email.' })

    expect(done).toMatchObject({
      status: 'done',
      completedAt: 5_000,
      completionNote: 'Sent by email.',
    })
    expect(store.openCommitments()).toEqual([])
    await expect(store.completeCommitment(commitment.id)).rejects.toThrow(/already done/)
    await expect(store.completeCommitment('com-nope')).rejects.toBeInstanceOf(
      KnowledgeNotFoundError,
    )
  })

  it('writes the file with mode 0600 and reads the same records back', async () => {
    const store = open()
    await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: { kind: 'url', url: 'https://acme.example/team', title: 'Team' },
    })
    await store.recordCommitment({
      entity: { name: 'Ana' },
      direction: 'owed-to-owner',
      description: 'Send the contract.',
      dueDate: '2026-12-01',
      source: said,
    })

    expect((await stat(file)).mode & 0o777).toBe(0o600)
    const reopened = open()
    expect(reopened.entities()).toEqual(store.entities())
    const [ana] = reopened.entities()
    expect(reopened.profile(ana!.id)).toEqual(store.profile(ana!.id))
  })

  it('keeps memory as it is on disk when a save fails', async () => {
    const store = open()
    await store.recordFact({ entity: { name: 'Ana' }, statement: 'Saved.', source: said })
    await chmod(join(dir, 'state'), 0o500)

    try {
      await expect(
        store.recordFact({ entity: { name: 'Bia' }, statement: 'Refused.', source: said }),
      ).rejects.toThrow()
      expect(store.entities().map((e) => e.name)).toEqual(['Ana'])
    } finally {
      await chmod(join(dir, 'state'), 0o700)
    }
  })

  it('refuses a file that is not JSON, has another version or points at a missing entity', async () => {
    const flat = join(dir, 'knowledge.json')
    await writeFile(flat, '{nope')
    expect(() => createKnowledgeStore(flat)).toThrow(KnowledgeStoreError)
    await writeFile(flat, JSON.stringify({ version: 99, entities: [], facts: [], commitments: [] }))
    expect(() => createKnowledgeStore(flat)).toThrow(/unknown store version 99/)
    const orphan = {
      id: 'fact-1',
      entityId: 'ent-gone',
      statement: 'S.',
      source: said,
      recordedAt: 1,
    }
    await writeFile(
      flat,
      JSON.stringify({ version: 1, entities: [], facts: [orphan], commitments: [] }),
    )
    expect(() => createKnowledgeStore(flat)).toThrow(/fact-1 points at missing entity ent-gone/)
  })
})
