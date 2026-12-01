import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createKnowledgeStore } from '../../src/knowledge/knowledge-store.js'
import { createKnowledgeTools } from '../../src/knowledge/knowledge-tools.js'
import { KnowledgeNotFoundError } from '../../src/knowledge/knowledge-types.js'

let dir: string
let file: string
let clock: number

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'knowledge-timeline-'))
  file = join(dir, 'knowledge.json')
  clock = Date.UTC(2026, 10, 1)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const said = { kind: 'conversation' as const, conversationId: 'c-1' }

async function history() {
  const store = createKnowledgeStore(file, { now: () => clock })
  const { fact: first } = await store.recordFact({
    entity: { name: 'Ana', kind: 'person' },
    statement: 'Ana works at Initech.',
    source: said,
  })
  clock += 60_000
  const { commitment } = await store.recordCommitment({
    entity: { id: first.entityId },
    direction: 'owed-by-owner',
    description: 'Send Ana the slides.',
    source: said,
  })
  clock += 60_000
  const { fact: second } = await store.recordFact({
    entity: { id: first.entityId },
    statement: 'Ana works at Acme.',
    source: said,
    supersedes: first.id,
  })
  clock += 60_000
  await store.completeCommitment(commitment.id, { note: 'Sent by mail.' })
  return { store, first, second, commitment }
}

describe('the knowledge timeline', () => {
  it('lists every fact and commitment of an entity in time order, replaced facts included', async () => {
    const { store, first, second, commitment } = await history()

    const { entity, entries } = store.timeline(first.entityId)

    expect(entity.name).toBe('Ana')
    expect(entries.map((e) => e.type)).toEqual([
      'entity_created',
      'fact_recorded',
      'commitment_recorded',
      'fact_recorded',
      'fact_superseded',
      'commitment_completed',
    ])
    expect(entries.map((e) => e.at)).toEqual([...entries.map((e) => e.at)].sort((a, b) => a - b))
    expect(entries[4]).toMatchObject({ fact: { id: first.id }, supersededBy: { id: second.id } })
    expect(entries[5]).toMatchObject({ commitment: { id: commitment.id, status: 'done' } })
  })

  it('throws KnowledgeNotFoundError for an unknown entity', () => {
    expect(() => createKnowledgeStore(file).timeline('ent-missing')).toThrow(KnowledgeNotFoundError)
  })

  it('answers knowledge_timeline by name with dated entries and which fact replaced which', async () => {
    const { store, first, second } = await history()
    const tool = createKnowledgeTools({ store }).find((t) => t.name === 'knowledge_timeline')!

    const output = JSON.parse(String(await tool.handler({ entity: 'ana' }, undefined))) as {
      ok: boolean
      entries: { at: string; type: string; replacedBy?: { factId: string } }[]
      omitted: number
    }
    const limited = JSON.parse(
      String(await tool.handler({ entity: 'Ana', limit: 2 }, undefined)),
    ) as { entries: unknown[]; omitted: number }

    expect(output.ok).toBe(true)
    expect(output.entries[0]?.at).toBe('2026-11-01T00:00:00.000Z')
    expect(output.entries.find((e) => e.type === 'fact_superseded')).toMatchObject({
      factId: first.id,
      replacedBy: { factId: second.id },
    })
    expect(limited.entries).toHaveLength(2)
    expect(limited.omitted).toBe(4)
  })

  it('reads a file another process replaced before answering', async () => {
    const { store } = await history()
    const other = join(dir, 'other.json')
    const fresh = createKnowledgeStore(other)
    await fresh.recordFact({
      entity: { name: 'Bruno' },
      statement: 'Bruno plays chess.',
      source: said,
    })
    const { readFile } = await import('node:fs/promises')
    // An atomic replace, as a restore from another process does it.
    await writeFile(`${file}.tmp`, await readFile(other, 'utf8'))
    const { rename } = await import('node:fs/promises')
    await rename(`${file}.tmp`, file)

    expect(store.entities().map((e) => e.name)).toEqual(['Bruno'])
  })
})
