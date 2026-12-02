/**
 * Recall from the knowledge store in an owner's direct chat (OC-121): the real SDK runs each turn
 * against an OpenAI-compatible model stub on loopback, with the knowledge store and its search
 * index on disk.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import { knowledgeRecallPlugins, knowledgeTools, readKnowledgeSettings, type KnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { messageEvent } from './fakes.js'
import { startModelStub } from './model-stub.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

const dir = (name: string): string => mkdtempSync(join(tmpdir(), `loopclaw-recall-${name}-`))
const dm = (sender: string, text: string): MessageEvent => ({ ...messageEvent('telegram', text, sender), channel: { type: 'dm', id: sender } }) as MessageEvent
// Assembled at run time so no key-shaped literal sits in the source; the stub accepts any key.
const stubKey = ['sk', 'stub', 'recall', 'loopback', 'only'].join('-')

async function seeded(): Promise<{ workspace: string; settings: KnowledgeSettings }> {
  const workspace = dir('ws')
  const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'on' }, workspace)!
  await settings.store.recordFact({
    entity: { name: 'Billing service', kind: 'project' },
    statement: 'We chose Postgres over SQLite for the billing service.',
    claimKind: 'decision',
    source: { kind: 'conversation', conversationId: 'telegram:741', excerpt: 'vamos de Postgres no billing' },
  })
  return { workspace, settings }
}

/** The text of the last user message the model was sent. */
function lastUserText(request: Record<string, unknown> | undefined): string {
  const messages = (request?.messages ?? []) as { role: string; content: unknown }[]
  return JSON.stringify(messages.filter((m) => m.role === 'user').at(-1)?.content ?? '')
}

async function turn(options: { sender: string; owners: string; workspace: string; settings: KnowledgeSettings; lines: string[] }) {
  const model = await startModelStub([{ text: 'Postgres.' }])
  vi.stubEnv('OPENAI_API_BASE_URL', model.url)
  vi.stubEnv('HOME', dir('home'))
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: stubKey,
      LOOPCLAW_WORKSPACE: options.workspace,
      LOOPCLAW_STATE_DIR: dir('state'),
      LOOPCLAW_OWNERS: options.owners,
      LOOPCLAW_MEMORY: 'off',
    },
    write: () => undefined,
    ownerChatPlugins: () => knowledgeRecallPlugins(options.settings, (line) => options.lines.push(line)),
  })
  const text = 'which database does the billing service use?'
  await chat.withAgent(dm(options.sender, text), async (lease) => {
    await (await lease.agent.send(text)).wait()
    lease.release()
  })
  await chat.sessions.disposeAll()
  await model.close()
  return model
}

describe('knowledge recall in chats', () => {
  it('brings the owner\'s recorded decision into their direct chat, framed, and logs it', async () => {
    const { workspace, settings } = await seeded()
    const lines: string[] = []

    const model = await turn({ sender: '741', owners: 'telegram:741', workspace, settings, lines })

    const sent = lastUserText(model.requests[0])
    expect(sent).toContain('memory-context')
    expect(sent).toContain('We chose Postgres over SQLite for the billing service.')
    expect(lines).toEqual([expect.stringMatching(/^loopclaw-knowledge: recall injected fact-[a-z0-9]+ \(\d+ chars, \d+ ms\)$/)])
  })

  it('brings nothing into the chat of someone who is not an owner', async () => {
    const { workspace, settings } = await seeded()
    const lines: string[] = []

    const model = await turn({ sender: '742', owners: 'telegram:999', workspace, settings, lines })

    expect(lastUserText(model.requests[0])).not.toContain('memory-context')
    expect(lines).toEqual([])
  })

  it('gives the agents knowledge_search with recall on, and the pin tool only to the owner', async () => {
    const { settings } = await seeded()

    const shared = knowledgeTools(settings)
    const owner = knowledgeTools(settings, { owner: true })
    const pin = { action: 'pin', summary: 'Billing runs on Postgres.', triggers: ['billing'] }

    expect(shared.map((tool) => tool.name)).toContain('knowledge_search')
    expect(JSON.parse(String(await shared.find((t) => t.name === 'knowledge_recall_pin')?.handler(pin, {})))).toMatchObject({ ok: false })
    expect(JSON.parse(String(await owner.find((t) => t.name === 'knowledge_recall_pin')?.handler(pin, {})))).toMatchObject({ ok: true })
  })

  it('refuses a recall switch that is not on or off', () => {
    expect(() => readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'yes' }, dir('ws'))).toThrow(LoopClawConfigError)
  })

  it('has no recall plugin and no search tool with recall off', () => {
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, dir('ws'))

    expect(knowledgeRecallPlugins(settings, () => undefined)).toEqual([])
    expect(knowledgeTools(settings).map((tool) => tool.name)).not.toContain('knowledge_search')
  })
})
