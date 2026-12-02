/**
 * Knowledge recall through `startLoopClaw` over the real SDK, its model replaced by the loopback
 * stub: `LOOPCLAW_KNOWLEDGE_RECALL=on` must reach an owner's direct chat by way of the app's own
 * composition, not only when a test hands the plugin to `chatSessions` itself.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../src/composition.js'
import type { RunningLoopClaw } from '../src/composition.js'
import { readKnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { messageEvent, waitFor } from './fakes.js'
import { startModelStub } from './session-model-stub.js'
import type { ModelStub } from './session-model-stub.js'

// Assembled at run time so no key-shaped literal sits in the source; the stub accepts any key.
const STUB_KEY = ['sk', 'stub', 'recall', 'start', 'only'].join('-')
const DECISION = 'We chose Postgres over SQLite for the billing service.'
const QUESTION = 'which database does the billing service use?'

const running: RunningLoopClaw[] = []
const roots: string[] = []
const stubs: ModelStub[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const stub of stubs.splice(0)) await stub.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// The SDK keeps one live agent per id for the whole process, so each case talks from its own sender.
const dm = (sender: string, text: string): MessageEvent => ({ ...messageEvent('telegram', text, sender), channel: { type: 'dm', id: sender } }) as MessageEvent

/** A workspace whose knowledge store already holds the owner's decision. */
async function seededWorkspace(): Promise<{ readonly workspace: string; readonly state: string }> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-recall-start-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const state = join(root, 'state')
  mkdirSync(workspace)
  mkdirSync(state)
  const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace)!
  await settings.store.recordFact({
    entity: { name: 'Billing service', kind: 'project' },
    statement: DECISION,
    claimKind: 'decision',
    source: { kind: 'conversation', conversationId: 'telegram:741', excerpt: 'vamos de Postgres no billing' },
  })
  return { workspace, state }
}

/** Start the app over the stub, deliver one DM from `sender`, and return what the model was sent. */
async function askOverStart(env: Record<string, string>, sender: string): Promise<{ readonly userText: string; readonly output: string }> {
  const { workspace, state } = await seededWorkspace()
  const stub = await startModelStub()
  stubs.push(stub)
  vi.stubEnv('HOME', state)
  const capture = capturingStream()
  const { adapters, builders } = fakeBuilders()
  const app = await startLoopClaw({
    env: { ...OPEN_DMS, LOOPCLAW_MEMORY: 'off', OPENROUTER_API_KEY: STUB_KEY, LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_STATE_DIR: state, ...env },
    agentFactory: () => {
      throw new Error('the /control factory must not build a chat agent')
    },
    importFreeAgentFactory: () => Agent.create({ apiKey: STUB_KEY, model: { id: 'openai/stub', url: stub.url }, local: { cwd: workspace, sessionDir: join(workspace, '.workers') } }),
    getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'openai/stub', url: stub.url } }),
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capture],
  })
  running.push(app)
  await app.loop.ready
  const telegram = adapters.get('telegram')!
  await telegram.deliver(dm(sender, QUESTION))
  await waitFor(() => telegram.sent.length === 1, 15_000, 'the reply to the question')
  const userTexts = stub.userTexts(stub.requests[0]!)
  return { userText: userTexts.at(-1) ?? '', output: capture.text() }
}

describe('knowledge recall through startLoopClaw', () => {
  it('brings the recorded decision into the owner\'s direct chat', { timeout: 30_000 }, async () => {
    const { userText, output } = await askOverStart({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'on', LOOPCLAW_OWNERS: 'telegram:741' }, '741')

    expect(userText).toContain('memory-context')
    expect(userText).toContain(DECISION)
    expect(output).toMatch(/loopclaw-knowledge: recall injected fact-[a-z0-9]+/)
  })

  it('brings nothing into the owner\'s chat with recall off', { timeout: 30_000 }, async () => {
    const { userText } = await askOverStart({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_OWNERS: 'telegram:743' }, '743')

    expect(userText).not.toContain('memory-context')
    expect(userText).not.toContain(DECISION)
  })

  it('brings nothing into the direct chat of someone who is not an owner', { timeout: 30_000 }, async () => {
    const { userText } = await askOverStart({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'on', LOOPCLAW_OWNERS: 'telegram:999' }, '742')

    expect(userText).not.toContain('memory-context')
    expect(userText).not.toContain(DECISION)
  })
})
