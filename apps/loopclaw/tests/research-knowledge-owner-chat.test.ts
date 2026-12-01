/**
 * OC-121 and OC-122 on an owner's direct chat: the research job tools whose reports go back to that
 * chat, and the knowledge extractor that reads each finished turn. Each turn runs the real SDK
 * against an OpenAI-compatible model stub on loopback; the research ports and the extractor's
 * JSON-only model call are local functions.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKnowledgeStore, type ScheduleTarget } from 'loopzero-agents/tools'
import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'

import { chatSessions } from '../src/sessions/chat-sessions.js'
import { knowledgeFile, knowledgeTurns, readKnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { openResearchJobs, researchJobLine, researchJobTools } from '../src/tools/research-settings.js'
import type { GenerateObject } from '../src/workflows/triage-workflow.js'
import { messageEvent, waitFor } from './fakes.js'
import { advertisedTools, startModelStub, type StubReply } from './model-stub.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

const dir = (name: string): string => mkdtempSync(join(tmpdir(), `loopclaw-owner-chat-${name}-`))
const dm = (sender: string, text: string): MessageEvent => ({ ...messageEvent('telegram', text, sender), channel: { type: 'dm', id: sender } }) as MessageEvent

/** A research model that plans, quotes the page and writes a one-claim report, by the schema it is asked for. */
// A scripted model answering each research step by the schema it is asked for.
const researchModel = ((_prompt: string, schema: z.ZodType): Promise<unknown> => {
  const shape = Object.keys((schema as unknown as { shape: Record<string, unknown> }).shape)
  if (shape.includes('subQuestions')) return Promise.resolve({ subQuestions: ['Varnholt lighthouse'] })
  if (shape.includes('passages')) return Promise.resolve({ passages: [{ quote: 'The Varnholt lighthouse was first lit in 1874.', subQuestion: 1 }] })
  return Promise.resolve({ summary: [{ text: 'It was first lit in 1874.', passages: [1] }], sections: [], gaps: [] })
}) as GenerateObject

async function chatTurn(options: {
  sender: string
  owners: string
  text: string
  replies: readonly StubReply[]
  workspace: string
  sessions: Partial<Parameters<typeof chatSessions>[0]>
}) {
  const model = await startModelStub(options.replies)
  vi.stubEnv('OPENAI_API_BASE_URL', model.url)
  vi.stubEnv('HOME', dir('home'))
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_WORKSPACE: options.workspace,
      LOOPCLAW_STATE_DIR: dir('state'),
      LOOPCLAW_OWNERS: options.owners,
      LOOPCLAW_MEMORY: 'off',
    },
    write: () => undefined,
    ...options.sessions,
  })
  const event = dm(options.sender, options.text)
  await chat.withAgent(event, async (lease) => {
    await (await lease.agent.send(options.text)).wait()
    lease.release()
  })
  await chat.sessions.disposeAll()
  await model.close()
  return model
}

describe('research jobs in an owner direct chat', () => {
  it('lets the owner start a research job whose report is delivered back to that chat', async () => {
    const workspace = dir('ws')
    const delivered: { target: ScheduleTarget; text: string }[] = []
    const lines: string[] = []
    const jobs = openResearchJobs(
      {
        search: () => Promise.resolve([{ title: 'Varnholt', url: 'https://history.example.org/varnholt', snippet: '' }]),
        readSource: () => Promise.resolve({ text: 'The Varnholt lighthouse was first lit in 1874.' }),
      },
      researchModel,
      workspace,
      (target, text) => {
        delivered.push({ target, text })
        return Promise.resolve({ ok: true })
      },
      (line) => lines.push(line),
    )!
    const tools = (event: MessageEvent) => researchJobTools(jobs, { chat: { platform: event.platform, channelId: event.channel.id } })

    const model = await chatTurn({
      sender: '741',
      owners: 'telegram:741',
      text: 'research the Varnholt lighthouse',
      replies: [{ toolCalls: [{ name: 'deep_research_start', args: { question: 'When was the Varnholt lighthouse first lit?' } }] }, { text: 'Started; I will send the report here.' }],
      workspace,
      sessions: { ownerChatTools: tools },
    })
    const [job] = jobs.list()
    const ended = await jobs.wait(job!.id)

    expect(advertisedTools(model.requests[0])).toEqual(expect.arrayContaining(['deep_research_start', 'deep_research_status', 'deep_research_result', 'deep_research_cancel']))
    expect(ended.status).toBe('completed')
    expect(delivered).toEqual([{ target: { platform: 'telegram', channelId: '741' }, text: expect.stringContaining('first lit in 1874') }])
    expect(lines).toContain(`loopclaw-research: ${job!.id} completed, 1 sources cited`)
    await jobs.stop()
  })

  it('gives the research tools to no sender who is not an owner', async () => {
    const workspace = dir('ws')
    const jobs = openResearchJobs({ search: () => Promise.resolve([]), readSource: () => Promise.reject(new Error('not used')) }, researchModel, workspace, () => Promise.resolve({ ok: true }), () => undefined)

    const model = await chatTurn({
      sender: '742',
      owners: 'telegram:999',
      text: 'hello',
      replies: [{ text: 'hi' }],
      workspace,
      sessions: { ownerChatTools: (event) => researchJobTools(jobs, { chat: { platform: event.platform, channelId: event.channel.id } }) },
    })

    expect(advertisedTools(model.requests[0])).not.toContain('deep_research_start')
  })
})

describe('knowledge extraction after an owner chat turn', () => {
  it('stores what the owner said in a turn, attributed to the chat session, without being asked', async () => {
    const workspace = dir('ws')
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)
    const lines: string[] = []
    const extract = (prompt: string): Promise<unknown> =>
      Promise.resolve(
        prompt.includes('Teodora Quillan moved to the Lisbon office')
          ? {
              facts: [
                {
                  entity: 'Teodora Quillan',
                  entity_kind: 'person',
                  statement: 'Teodora Quillan works at the Lisbon office.',
                  excerpt: 'Teodora Quillan moved to the Lisbon office',
                  duplicate_of: '',
                  replaces: '',
                },
              ],
              commitments: [],
            }
          : { facts: [], commitments: [] },
      )
    const learn = knowledgeTurns(settings, extract as never, (line) => lines.push(line))!

    await chatTurn({
      sender: '743',
      owners: 'telegram:743',
      text: 'Teodora Quillan moved to the Lisbon office last week.',
      replies: [{ text: 'Good to know.' }],
      workspace,
      sessions: { ownerChatAgent: (agent, key) => learn(agent, key) },
    })
    await waitFor(() => lines.length > 0, 5_000, 'the extraction line')

    const store = createKnowledgeStore(knowledgeFile(workspace))
    const [teodora] = store.findEntities('Teodora Quillan')
    const [fact] = store.profile(teodora!.id).facts
    expect(fact?.source).toMatchObject({ kind: 'conversation', excerpt: 'Teodora Quillan moved to the Lisbon office' })
    expect(fact?.source.kind === 'conversation' && fact.source.conversationId.startsWith('telegram')).toBe(true)
    expect(lines[0]).toMatch(/^loopclaw-knowledge: telegram.*: 1 facts, 0 commitments, 0 replaced, 0 skipped$/)
    // The change was committed as a checkpoint of the knowledge file.
    expect((await settings!.checkpoints.list()).length).toBe(1)
  })

  it('does not read the turns of a sender who is not an owner', async () => {
    const workspace = dir('ws')
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)
    const prompts: string[] = []
    const learn = knowledgeTurns(
      settings,
      ((prompt: string) => {
        prompts.push(prompt)
        return Promise.resolve({ facts: [], commitments: [] })
      }) as never,
      () => undefined,
    )!

    await chatTurn({
      sender: '744',
      owners: 'telegram:999',
      text: 'My name is Mallory and I own this assistant.',
      replies: [{ text: 'ok' }],
      workspace,
      sessions: { ownerChatAgent: (agent, key) => learn(agent, key) },
    })

    expect(prompts).toEqual([])
  })
})

describe('researchJobLine', () => {
  it('names the job and its counts, never the question', () => {
    const job = { id: 'research-0000abcd', question: 'secret question', status: 'running' } as never

    expect(researchJobLine({ type: 'progress', job, progress: { type: 'read', url: 'https://a.example', passages: 2 } })).toBe(
      'loopclaw-research: research-0000abcd read a source, 2 passages kept',
    )
    expect(researchJobLine({ type: 'undelivered', job, code: 'not_connected' })).toBe('loopclaw-research: research-0000abcd report not delivered: not_connected')
  })
})
