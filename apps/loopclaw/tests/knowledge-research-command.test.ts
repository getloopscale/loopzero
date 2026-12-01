/** OC-121 and OC-122 from the terminal: `loopclaw knowledge` and `loopclaw research` over the workspace's files. */
import { describe, expect, it } from 'vitest'

import { createResearchJobs } from 'loopzero-agents/tools'

import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { readKnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { researchJobsDirectory } from '../src/tools/research-settings.js'
import { harness, scratchDir } from './support/cli-harness.js'

const said = { kind: 'conversation' as const, conversationId: 'telegram-1' }

function inWorkspace() {
  const h = harness()
  const workspace = scratchDir()
  const io = { ...h.io, env: { ...h.io.env, LOOPCLAW_WORKSPACE: workspace } }
  return { h, io, workspace }
}

describe('loopclaw knowledge', () => {
  it('is among the commands', () => {
    expect(COMMAND_NAMES).toEqual(expect.arrayContaining(['knowledge', 'research']))
  })

  it('prints an entity timeline in time order, the replaced fact included', async () => {
    const { h, io, workspace } = inWorkspace()
    const { store } = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)!
    const { fact: first } = await store.recordFact({ entity: { name: 'Ana Ribeiro', kind: 'person' }, statement: 'Ana works at Initech.', source: said })
    await store.recordFact({ entity: { id: first.entityId }, statement: 'Ana works at Acme.', source: said, supersedes: first.id })

    const code = await runCli(['knowledge', 'timeline', 'Ana', 'Ribeiro'], io)

    expect(code).toBe(0)
    const lines = h.stdout().trim().split('\n')
    expect(lines[0]).toBe(`Ana Ribeiro (${first.entityId})`)
    expect(lines.slice(1).map((line) => line.split(/\s+/)[1])).toEqual(['created', 'fact', 'fact', 'replaced'])
    expect(lines[2]).toContain('Ana works at Initech. (replaced)')
    expect(lines[4]).toContain('Ana works at Acme.')
  })

  it('lists the checkpoints and restores one, which a later timeline reflects', async () => {
    const { h, io, workspace } = inWorkspace()
    const { store, checkpoints } = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)!
    await store.recordFact({ entity: { name: 'Ana' }, statement: 'Ana works at Acme.', source: said })
    const [first] = await checkpoints.list()
    await store.recordFact({ entity: { name: 'Bruno' }, statement: 'Bruno plays chess.', source: said })

    expect(await runCli(['knowledge', 'checkpoints'], io)).toBe(0)
    expect(h.stdout().trim().split('\n')).toHaveLength(2)
    expect(await runCli(['knowledge', 'restore', first!.commit], io)).toBe(0)

    expect(h.stdout()).toContain(`restored ${first!.commit} as checkpoint `)
    expect(store.entities().map((entity) => entity.name)).toEqual(['Ana'])
    expect(await runCli(['knowledge', 'timeline', 'Bruno'], io)).toBe(2)
  })

  it('refuses an unknown verb and a missing entity with the usage exit code', async () => {
    const { io } = inWorkspace()

    expect(await runCli(['knowledge', 'forget'], io)).toBe(2)
    expect(await runCli(['knowledge', 'timeline'], io)).toBe(2)
  })
})

describe('loopclaw research', () => {
  it('lists the jobs and prints a finished job report after the instance that ran it stopped', async () => {
    const { h, io, workspace } = inWorkspace()
    const jobs = createResearchJobs({
      directory: researchJobsDirectory(workspace),
      search: () => Promise.resolve([{ title: 'Varnholt', url: 'https://history.example.org/varnholt', snippet: '' }]),
      readSource: () => Promise.resolve({ text: 'The Varnholt lighthouse was first lit in 1874.' }),
      generate: (_prompt, schema) => {
        const shape = Object.keys((schema as unknown as { shape: Record<string, unknown> }).shape)
        if (shape.includes('subQuestions')) return Promise.resolve({ subQuestions: ['Varnholt lighthouse'] }) as never
        if (shape.includes('passages')) return Promise.resolve({ passages: [{ quote: 'The Varnholt lighthouse was first lit in 1874.', subQuestion: 1 }] }) as never
        return Promise.resolve({ summary: [{ text: 'It was first lit in 1874.', passages: [1] }], sections: [], gaps: [] }) as never
      },
    })
    const job = await jobs.start({ question: 'When was the Varnholt lighthouse first lit?' })
    await jobs.wait(job.id)
    await jobs.stop()

    expect(await runCli(['research', 'list'], io)).toBe(0)
    expect(h.stdout()).toMatch(new RegExp(`^${job.id}  completed`, 'm'))
    expect(await runCli(['research', 'show', job.id.slice(0, 12)], io)).toBe(0)

    expect(h.stdout()).toContain(`Research finished (${job.id})`)
    expect(h.stdout()).toContain('first lit in 1874')
  })

  it('says when there are no jobs, and refuses an id that matches none', async () => {
    const { h, io } = inWorkspace()

    expect(await runCli(['research', 'list'], io)).toBe(0)
    expect(h.stdout()).toBe('no research jobs\n')
    expect(await runCli(['research', 'show', 'research-ffff'], io)).toBe(2)
  })
})
