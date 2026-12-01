import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKnowledgeStore } from 'loopzero-agents/tools'
import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent } from '../../src/agent/create-agent.js'
import { createAgentFactory } from '../../src/control-plane/agent-factory.js'
import { knowledgeFile, knowledgeTools, knowledgeTurns, readKnowledgeSettings } from '../../src/tools/knowledge-settings.js'
import { createObjectGenerator } from '../../src/workflows/object-generator.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'

/**
 * The knowledge tools (LOOPCLAW_KNOWLEDGE=on) on a real model, from `/control` agents built the way
 * the start builds them. It runs only with LOOPCLAW_LIVE=1. Three turns, each on a fresh agent over
 * a store opened anew from the file, so what the second and third turns find was saved by the
 * first: the owner states a fact and a promise; asks what they owe; reports the promise kept. The
 * fact carries a code made at test time, so an answer that holds it was read from the store.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function liveEnv(): Readonly<Record<string, string | undefined>> {
  if (!process.env.LOOPCLAW_MODEL) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  return process.env
}

interface Turn {
  readonly answer: string
  readonly toolCalls: string[]
}

/** One turn on a fresh `/control`-shaped agent whose knowledge store is opened from `workspace`'s file. */
async function turn(workspace: string, prompt: string): Promise<Turn> {
  const env = liveEnv()
  const settings = resolveToolSettings({}, workspace, { warn: () => undefined })
  const tools = knowledgeTools(readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace))
  const agent = await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(settings, tools))
  const toolCalls: string[] = []
  try {
    const run = await agent.send(prompt)
    for await (const event of run.stream()) {
      if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
    }
    const outcome = await run.wait()
    if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify({ outcome, toolCalls })}`)
    return { answer: String((outcome as { result?: unknown }).result ?? ''), toolCalls }
  } finally {
    await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
  }
}

describe.skipIf(!LIVE)('the knowledge tools against a real model', () => {
  it('a real model records a fact and a promise with their source, recalls them later and marks the promise done', { timeout: 300_000, retry: 1 }, async () => {
    const code = `desk-${randomBytes(3).toString('hex')}`
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-knowledge-live-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))

    const told = await turn(
      workspace,
      `Remember two things with your knowledge tools. First, a fact: my colleague Teodora Quillan works on the Lisbon office move and her desk code is ${code}. ` +
        'Second, a promise: I promised Teodora Quillan to send her the Q4 budget slides by 2026-12-04. Record both, then confirm in one sentence.',
    )
    const afterTold = createKnowledgeStore(knowledgeFile(workspace))
    const teodora = afterTold.findEntities('Teodora Quillan')[0]
    const profile = teodora === undefined ? undefined : afterTold.profile(teodora.id)

    expect(told.toolCalls).toContain('knowledge_record_fact')
    expect(told.toolCalls).toContain('knowledge_record_commitment')
    expect(statSync(knowledgeFile(workspace)).mode & 0o777).toBe(0o600)
    expect(profile?.facts.some((fact) => fact.statement.includes(code))).toBe(true)
    // Each record names the conversation it came from: the run's thread, which the model never typed.
    for (const record of [...(profile?.facts ?? []), ...(profile?.openCommitments ?? [])]) {
      expect(record.source.kind).toBe('conversation')
      expect(record.source.kind === 'conversation' && record.source.conversationId.length > 0).toBe(true)
    }
    expect(profile?.openCommitments.map((c) => c.direction)).toEqual(['owed-by-owner'])
    expect(profile?.openCommitments[0]?.dueDate).toBe('2026-12-04')

    const asked = await turn(workspace, "Using your knowledge tools, tell me Teodora Quillan's desk code and what I still owe her.")

    expect(asked.toolCalls.some((name) => name === 'knowledge_lookup' || name === 'knowledge_open_commitments')).toBe(true)
    expect(asked.answer).toContain(code)
    expect(asked.answer.toLowerCase()).toContain('slides')

    const kept = await turn(workspace, 'I sent Teodora Quillan the Q4 budget slides today. Find that promise with your knowledge tools and mark it done.')

    expect(kept.toolCalls).toContain('knowledge_complete_commitment')
    const afterKept = createKnowledgeStore(knowledgeFile(workspace))
    expect(afterKept.openCommitments()).toEqual([])
  })

  it(
    'learns facts and a promise from real chat turns without a tool call, replaces a contradicted fact, and keeps a timeline and checkpoints that restore',
    { timeout: 300_000, retry: 1 },
    async () => {
      const env = liveEnv()
      const code = `desk-${randomBytes(3).toString('hex')}`
      const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-knowledge-extract-live-'))
      cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
      const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)!
      const lines: string[] = []
      // The wrapper composition puts on an owner's direct chat, with the start's JSON-only model call.
      const learn = knowledgeTurns(settings, createObjectGenerator(env, workspace), (line) => lines.push(line))!
      const conversation = 'telegram:live-owner'
      /** One chat turn on a fresh tool-less agent (as a chat agent is), then the wait for its extraction. */
      const chatTurn = async (prompt: string): Promise<string> => {
        const before = lines.length
        const agent = learn(await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(resolveToolSettings({}, workspace, { warn: () => undefined }), [])), conversation)
        try {
          const run = await agent.send(prompt)
          for await (const _event of run.stream()) {
            // Drained: the reply is not under test, the extraction after it is.
          }
          const outcome = await run.wait()
          if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}`)
        } finally {
          await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
        }
        const deadline = Date.now() + 120_000
        while (lines.length === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200))
        return lines.slice(before).join('\n')
      }

      const first = await chatTurn(
        `Quick update, no need to look anything up: my colleague Teodora Quillan works at Initech, and her desk code is ${code}. ` +
          'Also, I promised Teodora Quillan to send her the Q4 budget slides by 2026-12-04.',
      )
      const store = settings.store
      const teodora = store.findEntities('Teodora Quillan')[0]
      const learned = teodora === undefined ? undefined : store.profile(teodora.id)

      expect(first, first).toMatch(/^loopclaw-knowledge: telegram:live-owner: [1-9]\d* facts, [1-9]\d* commitments/)
      expect(learned?.facts.some((fact) => fact.statement.includes(code)), JSON.stringify(learned)).toBe(true)
      expect(learned?.openCommitments.map((c) => [c.direction, c.dueDate])).toEqual([['owed-by-owner', '2026-12-04']])
      for (const record of [...(learned?.facts ?? []), ...(learned?.openCommitments ?? [])]) {
        expect(record.source).toMatchObject({ kind: 'conversation', conversationId: conversation })
      }
      const initech = learned?.facts.find((fact) => fact.statement.includes('Initech'))
      expect(initech, JSON.stringify(learned?.facts)).toBeDefined()

      const second = await chatTurn('Correction about Teodora Quillan: she left Initech last month and now works at Acme Robotics.')

      expect(second, second).toMatch(/[1-9]\d* replaced/)
      const timeline = store.timeline(teodora!.id).entries
      const replaced = timeline.find((entry) => entry.type === 'fact_superseded')
      expect(replaced?.type === 'fact_superseded' && replaced.fact.id === initech!.id && replaced.supersededBy.statement.includes('Acme')).toBe(true)
      expect(timeline.map((entry) => entry.at)).toEqual([...timeline.map((entry) => entry.at)].sort((a, b) => a - b))
      // The timeline tool answers the same history by name, replaced fact included.
      const tool = knowledgeTools(settings).find((t) => t.name === 'knowledge_timeline')!
      const answered = JSON.parse(String(await tool.handler({ entity: 'Teodora Quillan' }, undefined))) as { entries: { type: string }[] }
      expect(answered.entries.map((entry) => entry.type)).toContain('fact_superseded')

      // Every change is a checkpoint; restoring the first puts Initech back as current.
      const checkpoints = await settings.checkpoints.list()
      expect(checkpoints.length).toBeGreaterThanOrEqual(3)
      const oldest = checkpoints.at(-1)!
      const kept = await store.restore(oldest.commit)
      const reopened = createKnowledgeStore(knowledgeFile(workspace))
      const restored = reopened.profile(reopened.findEntities('Teodora Quillan')[0]!.id)

      expect(kept?.message).toBe(`restore ${oldest.commit}`)
      expect(restored.facts.every((fact) => !fact.statement.includes('Acme'))).toBe(true)
    },
  )
})

