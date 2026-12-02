import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeCheckpoints } from '../../src/knowledge/knowledge-checkpoints.js'
import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools } from '../../src/knowledge/knowledge-tools.js'
import { KnowledgeConflictError, KnowledgeInputError } from '../../src/knowledge/knowledge-types.js'

let directory: string
let file: string
let store: KnowledgeStore

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'knowledge-graph-'))
  file = join(directory, 'knowledge.json')
  store = createKnowledgeStore(file)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const said = (excerpt: string) => ({
  kind: 'conversation' as const,
  conversationId: 'telegram:42',
  excerpt,
})

async function call(
  tools: CustomTool[],
  name: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown> & { ok: boolean }> {
  const tool = tools.find((entry) => entry.name === name)
  if (tool === undefined) throw new Error(`no tool ${name}`)
  return JSON.parse(String(await tool.handler(input, { threadId: 'chat-42' }))) as Record<
    string,
    unknown
  > & {
    ok: boolean
  }
}

describe('beliefs', () => {
  it('records who holds a belief and who asserts it', async () => {
    const { fact } = await store.recordFact({
      entity: { name: 'Billing service', kind: 'project' },
      statement: 'Postgres will be enough for five years.',
      claimKind: 'belief',
      heldBy: 'owner',
      assertionOrigin: 'user_belief',
      source: said('acho que Postgres aguenta cinco anos'),
    })

    expect(fact).toMatchObject({
      claimKind: 'belief',
      heldBy: 'owner',
      assertionOrigin: 'user_belief',
    })
  })

  it('refuses a belief without anyone holding it, and heldBy on another kind', async () => {
    const entity = { name: 'Billing service', kind: 'project' }

    await expect(
      store.recordFact({
        entity,
        statement: 'It will scale.',
        claimKind: 'belief',
        source: said('x'),
      }),
    ).rejects.toThrow(KnowledgeInputError)
    await expect(
      store.recordFact({
        entity,
        statement: 'It runs on Postgres.',
        heldBy: 'Ana',
        source: said('x'),
      }),
    ).rejects.toThrow(/heldBy is for beliefs only/)
  })
})

describe('connections', () => {
  it("lists an entity's connections both ways", async () => {
    const { relationship, from, to } = await store.recordRelationship({
      from: { name: 'Ana', kind: 'person' },
      to: { name: 'Acme', kind: 'organization' },
      label: 'works_at',
      source: said('Ana trabalha na Acme'),
    })

    expect(store.connections(from.id)).toEqual([{ relationship, direction: 'outgoing', other: to }])
    expect(store.connections(to.id)).toEqual([{ relationship, direction: 'incoming', other: from }])
  })

  it('refuses the same connection twice', async () => {
    const input = {
      from: { name: 'Ana', kind: 'person' },
      to: { name: 'Acme', kind: 'organization' },
      label: 'works_at',
      source: said('Ana trabalha na Acme'),
    }
    await store.recordRelationship(input)

    await expect(store.recordRelationship(input)).rejects.toThrow(KnowledgeConflictError)
  })

  it('drops a withdrawn connection from the answers and keeps it in the timeline', async () => {
    const { relationship, from } = await store.recordRelationship({
      from: { name: 'Ana', kind: 'person' },
      to: { name: 'Acme', kind: 'organization' },
      label: 'works_at',
      source: said('Ana trabalha na Acme'),
    })

    await store.withdraw(relationship.id, 'Ana left Acme.')

    expect(store.connections(from.id)).toEqual([])
    expect(store.timeline(from.id).entries.map((e) => e.type)).toContain('relationship_withdrawn')
  })
})

describe('withdrawing a claim', () => {
  it('removes it from the profile, keeps it in the file and refuses a second withdrawal', async () => {
    const { fact, entity } = await store.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana is allergic to peanuts.',
      source: said('Ana tem alergia a amendoim'),
    })

    await store.withdraw(fact.id, 'It was her sister.')

    expect(store.profile(entity.id).facts).toEqual([])
    expect(createKnowledgeStore(file).snapshot().facts.get(fact.id)).toMatchObject({
      withdrawReason: 'It was her sister.',
    })
    await expect(store.withdraw(fact.id, 'again')).rejects.toThrow(KnowledgeConflictError)
    await expect(
      store.recordFact({
        entity: { id: entity.id },
        statement: 'x',
        source: said('x'),
        supersedes: fact.id,
      }),
    ).rejects.toThrow(/was withdrawn/)
  })
})

describe('merging entities', () => {
  async function twoAnas() {
    const first = await store.recordFact({
      entity: { name: 'Ana Souza', kind: 'person', fields: { role: 'engineer' } },
      statement: 'Ana Souza works at Acme.',
      source: said('Ana Souza trabalha na Acme'),
    })
    const second = await store.recordFact({
      entity: {
        name: 'A. Souza',
        kind: 'person',
        aliases: ['ana@acme.example'],
        fields: { role: 'manager' },
      },
      statement: 'A. Souza likes tea.',
      source: said('A. Souza gosta de chá'),
    })
    return { survivor: first.entity, absorbed: second.entity }
  }

  it('answers for both under the survivor, with the absorbed names as aliases', async () => {
    const { survivor, absorbed } = await twoAnas()

    const merged = await store.merge({
      survivorId: survivor.id,
      absorbedId: absorbed.id,
      reason: 'Same person.',
    })

    expect(merged.survivor.aliases).toEqual(['A. Souza', 'ana@acme.example'])
    expect(merged.fieldConflicts).toEqual(['role'])
    expect(store.entities().map((e) => e.id)).toEqual([survivor.id])
    expect(store.profile(survivor.id).facts.map((f) => f.statement)).toEqual([
      'Ana Souza works at Acme.',
      'A. Souza likes tea.',
    ])
    expect(store.profile(absorbed.id).entity.id).toBe(survivor.id)
    expect(store.findEntities('ana@acme.example').map((e) => e.id)).toEqual([survivor.id])
    await expect(
      store.recordFact({ entity: { id: absorbed.id }, statement: 'x', source: said('x') }),
    ).rejects.toThrow(new RegExp(`merged into ${survivor.id}`))
  })

  it('undoes a merge, taking back only what the merge added', async () => {
    const { survivor, absorbed } = await twoAnas()
    await store.merge({ survivorId: survivor.id, absorbedId: absorbed.id, reason: 'Same person.' })

    const { restored, survivor: after } = await store.unmerge(absorbed.id, 'Two people after all.')

    expect(after.aliases).toEqual([])
    expect(after.fields).toEqual({ role: 'engineer' })
    expect(restored.mergedInto).toBeUndefined()
    expect(store.profile(absorbed.id).facts.map((f) => f.statement)).toEqual([
      'A. Souza likes tea.',
    ])
  })

  it('refuses to merge entities of two types', async () => {
    const person = await store.recordFact({
      entity: { name: 'Acme', kind: 'person' },
      statement: 'x',
      source: said('x'),
    })
    const company = await store.recordFact({
      entity: { name: 'Acme', kind: 'organization' },
      statement: 'y',
      source: said('y'),
    })

    await expect(
      store.merge({ survivorId: person.entity.id, absorbedId: company.entity.id, reason: 'r' }),
    ).rejects.toThrow(/only entities of one type merge/)
  })
})

describe('pins', () => {
  it("only the owner's conversation may pin, through the tool", async () => {
    const shared = createKnowledgeTools({ store })
    const owner = createKnowledgeTools({ store, canApprove: () => true })
    const input = { action: 'pin', summary: 'Billing runs on Postgres.', triggers: ['billing'] }

    expect(await call(shared, 'knowledge_recall_pin', input)).toMatchObject({
      ok: false,
      error: 'not_allowed',
    })
    expect(await call(owner, 'knowledge_recall_pin', input)).toMatchObject({ ok: true })
    expect(store.pins().map((p) => p.summary)).toEqual(['Billing runs on Postgres.'])
  })
})

describe('the history of a record', () => {
  it('lists each version of a claim from the checkpoints, newest first', async () => {
    const history = createKnowledgeCheckpoints(file)
    const errors: unknown[] = []
    const kept = createKnowledgeStore(file, {
      checkpoints: { history, onError: (e) => errors.push(e) },
    })
    const { fact, entity } = await kept.recordFact({
      entity: { name: 'Ana', kind: 'person' },
      statement: 'Ana works at Acme.',
      source: said('Ana trabalha na Acme'),
    })
    await kept.recordFact({
      entity: { id: entity.id },
      statement: 'Ana works at Initech.',
      source: said('Ana foi pra Initech'),
      supersedes: fact.id,
    })

    const versions = await kept.history(fact.id)

    expect(errors).toEqual([])
    expect(
      versions.map((v) => (v.record as { supersededBy?: string }).supersededBy === undefined),
    ).toEqual([false, true])
    await expect(kept.history('fact-missing')).rejects.toThrow(/no record/)
  })
})

describe('the knowledge tools for connections and corrections', () => {
  it('records a connection and lists it', async () => {
    const tools = createKnowledgeTools({ store })

    const recorded = await call(tools, 'knowledge_record_relationship', {
      from: 'Ana',
      from_kind: 'person',
      to: 'Acme',
      to_kind: 'organization',
      label: 'works_at',
      excerpt: 'Ana trabalha na Acme',
    })
    const listed = await call(tools, 'knowledge_connections', { entity: 'Ana' })

    expect(recorded).toMatchObject({
      ok: true,
      relationship: { label: 'works_at', source: { conversationId: 'chat-42' } },
    })
    expect(listed).toMatchObject({
      ok: true,
      connections: [{ label: 'works_at', direction: 'outgoing', other: { name: 'Acme' } }],
    })
  })

  it('answers a refusal for a label the ontology does not declare', async () => {
    const tools = createKnowledgeTools({ store })

    const answer = await call(tools, 'knowledge_record_relationship', {
      from: 'Ana',
      to: 'Acme',
      label: 'loves',
    })

    expect(answer).toMatchObject({ ok: false, error: 'knowledge_input_invalid' })
  })

  it('merges by name and describes the vocabulary', async () => {
    const tools = createKnowledgeTools({ store })
    await store.recordFact({
      entity: { name: 'Ana Souza', kind: 'person' },
      statement: 'a',
      source: said('a'),
    })
    await store.recordFact({
      entity: { name: 'Ana S.', kind: 'person' },
      statement: 'b',
      source: said('b'),
    })

    const merged = await call(tools, 'knowledge_merge', {
      survivor: 'Ana Souza',
      absorbed: 'Ana S.',
      reason: 'Same person.',
    })
    const ontology = await call(tools, 'knowledge_ontology', {})

    expect(merged).toMatchObject({ ok: true, survivor: { aliases: ['Ana S.'] } })
    expect(ontology).toMatchObject({
      ok: true,
      name: 'loopzero-knowledge-default',
      conflicts: [],
      diagnostics: [],
    })
  })

  it('records a belief the owner holds through the fact tool', async () => {
    const tools = createKnowledgeTools({ store })

    const answer = await call(tools, 'knowledge_record_fact', {
      entity: 'Billing service',
      kind: 'project',
      statement: 'Postgres will be enough for five years.',
      claim_kind: 'belief',
      held_by: 'owner',
      assertion_origin: 'user_belief',
      excerpt: 'acho que Postgres aguenta',
    })

    expect(answer).toMatchObject({
      ok: true,
      fact: { claimKind: 'belief', heldBy: 'owner', assertionOrigin: 'user_belief' },
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 2 })
  })
})
