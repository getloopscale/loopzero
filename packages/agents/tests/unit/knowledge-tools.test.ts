import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeStore, type KnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools, KNOWLEDGE_TOOL_NAMES } from '../../src/knowledge/knowledge-tools.js'

let dir: string
let store: KnowledgeStore
let tools: CustomTool[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'knowledge-tools-'))
  store = createKnowledgeStore(join(dir, 'knowledge.json'))
  tools = createKnowledgeTools({ store })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function call(
  name: string,
  input: Record<string, unknown>,
  run: { threadId?: string } = { threadId: 'chat-42' },
) {
  const tool = tools.find((entry) => entry.name === name)
  if (tool === undefined) throw new Error(`no tool ${name}`)
  const output = await tool.handler(input, run)
  return JSON.parse(String(output)) as Record<string, unknown> & { ok: boolean }
}

describe('createKnowledgeTools', () => {
  it('builds every tool KNOWLEDGE_TOOL_NAMES lists but knowledge_search, which needs an index', () => {
    expect(tools.map((tool) => tool.name)).toEqual(
      KNOWLEDGE_TOOL_NAMES.filter((name) => name !== 'knowledge_search'),
    )
  })

  it('attributes a fact to the conversation it was recorded in', async () => {
    const result = await call('knowledge_record_fact', {
      entity: 'Ana Souza',
      kind: 'person',
      statement: 'Ana is allergic to peanuts.',
      excerpt: 'by the way I am allergic to peanuts',
    })

    expect(result).toMatchObject({
      ok: true,
      entityCreated: true,
      fact: {
        source: {
          kind: 'conversation',
          conversationId: 'chat-42',
          excerpt: 'by the way I am allergic to peanuts',
        },
      },
    })
  })

  it('records the claim kind it is given, a fact by default, and shows it on lookup', async () => {
    await call('knowledge_record_fact', {
      entity: 'Lisbon move',
      kind: 'project',
      statement: 'The Lisbon move uses Postgres.',
      claim_kind: 'decision',
      excerpt: 'we decided on Postgres for the Lisbon move',
    })
    await call('knowledge_record_fact', {
      entity: 'Lisbon move',
      statement: 'The Lisbon move starts in March.',
      excerpt: 'the move starts in March',
    })

    const found = await call('knowledge_lookup', { query: 'Lisbon move' })

    const facts = (found.entities as { facts: { statement: string; claimKind: string }[] }[])[0]
      ?.facts
    expect(facts?.map((f) => [f.statement, f.claimKind])).toEqual([
      ['The Lisbon move uses Postgres.', 'decision'],
      ['The Lisbon move starts in March.', 'fact'],
    ])
  })

  it('attributes a fact read on a page to that page', async () => {
    const result = await call('knowledge_record_fact', {
      entity: 'Acme',
      kind: 'organization',
      statement: 'Acme was founded in 1999.',
      source_url: 'https://acme.example/about',
      source_title: 'About Acme',
    })

    expect(result).toMatchObject({
      ok: true,
      fact: { source: { kind: 'url', url: 'https://acme.example/about', title: 'About Acme' } },
    })
  })

  it('refuses a record it cannot attribute, and stores nothing', async () => {
    const result = await call('knowledge_record_fact', { entity: 'Ana', statement: 'S.' }, {})

    expect(result).toMatchObject({ ok: false, error: 'no_provenance' })
    expect(store.entities()).toEqual([])
  })

  it('looks an entity up with its current facts, their sources and dates, and its open commitments', async () => {
    await call('knowledge_record_fact', {
      entity: 'Ana',
      kind: 'person',
      aliases: ['Aninha'],
      statement: 'Ana works at Acme.',
    })
    await call('knowledge_record_commitment', {
      entity: 'Ana',
      direction: 'owed-by-owner',
      description: 'Send Ana the slides.',
      due_date: '2026-12-03',
    })

    const result = await call('knowledge_lookup', { query: 'aninha' })

    expect(result).toMatchObject({
      ok: true,
      entities: [
        {
          name: 'Ana',
          facts: [
            {
              statement: 'Ana works at Acme.',
              source: { kind: 'conversation', conversationId: 'chat-42' },
            },
          ],
          openCommitments: [
            {
              description: 'Send Ana the slides.',
              dueDate: '2026-12-03',
              direction: 'owed-by-owner',
            },
          ],
        },
      ],
    })
    const [entity] = result.entities as { facts: { recordedAt: string }[] }[]
    expect(entity!.facts[0]!.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('replaces a fact by id so the lookup shows only the correction', async () => {
    const first = await call('knowledge_record_fact', {
      entity: 'Ana',
      kind: 'person',
      statement: 'Ana lives in Porto.',
    })
    const factId = (first.fact as { id: string }).id

    await call('knowledge_record_fact', {
      entity: 'Ana',
      statement: 'Ana moved to Lisbon.',
      replaces_fact_id: factId,
    })
    const result = await call('knowledge_lookup', { query: 'Ana' })

    expect(
      (result.entities as { facts: { statement: string }[] }[])[0]!.facts.map((f) => f.statement),
    ).toEqual(['Ana moved to Lisbon.'])
  })

  it('lists open commitments with one entity and marks one done', async () => {
    const recorded = await call('knowledge_record_commitment', {
      entity: 'Bia',
      kind: 'person',
      direction: 'owed-to-owner',
      description: 'Bia returns the book.',
    })
    await call('knowledge_record_commitment', {
      entity: 'Ana',
      kind: 'person',
      direction: 'owed-by-owner',
      description: 'Call Ana.',
    })
    const id = (recorded.commitment as { id: string }).id

    const open = await call('knowledge_open_commitments', { entity: 'bia' })
    const done = await call('knowledge_complete_commitment', { id, note: 'Got it back.' })
    const after = await call('knowledge_open_commitments', {})

    expect(open).toMatchObject({
      ok: true,
      commitments: [{ id, entity: 'Bia', description: 'Bia returns the book.' }],
    })
    expect(done).toMatchObject({
      ok: true,
      commitment: { id, status: 'done', completionNote: 'Got it back.' },
    })
    expect((after.commitments as { description: string }[]).map((c) => c.description)).toEqual([
      'Call Ana.',
    ])
  })

  it('answers an unknown commitment id and an unknown entity as refusals the model can read', async () => {
    expect(await call('knowledge_complete_commitment', { id: 'com-nope' })).toMatchObject({
      ok: false,
      error: 'knowledge_not_found',
    })
    expect(await call('knowledge_open_commitments', { entity: 'Nobody' })).toMatchObject({
      ok: false,
      error: 'not_found',
    })
  })
})
