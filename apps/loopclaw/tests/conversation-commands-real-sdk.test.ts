/**
 * `/fork`, `/btw`, `/export` and `/allowlist` through `startLoopClaw` over the real SDK, its model
 * replaced by the loopback stub: the transcripts are the SDK's own files, the sessions the app's
 * own pool, and the access policy the app's own hook.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent, readSessionMessages, withCwdMutex } from 'loopzero-sdk'
import { transcriptFileOf, whenTranscriptWritten } from 'loopzero-host/chat-commands'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../src/composition.js'
import { agentIdFor } from '../src/sessions/session-agents.js'
import { sessionKeyFor } from '../src/sessions/session-key.js'
import type { RunningLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { messageEvent, waitFor } from './fakes.js'
import type { FakeAdapter } from './fakes.js'
import { startModelStub } from './session-model-stub.js'
import type { ModelStub } from './session-model-stub.js'

/** The SDK's openai profile refuses a key that does not look like one, so the stub runs get this. */
const STUB_KEY = 'sk-stub-key-0123456789'

const running: RunningLoopClaw[] = []
const roots: string[] = []
const stubs: ModelStub[] = []
afterAll(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const stub of stubs.splice(0)) await stub.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function freshRoot(): { readonly workspace: string; readonly state: string } {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-conversation-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const state = join(root, 'state')
  mkdirSync(workspace)
  mkdirSync(state)
  return { workspace, state }
}

async function startOverStub(env: Record<string, string>) {
  const stub = await startModelStub()
  stubs.push(stub)
  const { adapters, builders } = fakeBuilders()
  const app = await startLoopClaw({
    env: { ...OPEN_DMS, LOOPCLAW_MEMORY: 'off', OPENROUTER_API_KEY: STUB_KEY, ...env },
    agentFactory: () => {
      throw new Error('the /control factory must not build a chat agent')
    },
    // The workers' factory, which a scheduled run (`/loop`) builds its agent with: over the stub too.
    importFreeAgentFactory: () =>
      Agent.create({ apiKey: STUB_KEY, model: { id: 'openai/stub', url: stub.url }, local: { cwd: env.LOOPCLAW_WORKSPACE!, sessionDir: join(env.LOOPCLAW_WORKSPACE!, '.workers') } }),
    getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'openai/stub', url: stub.url } }),
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
  })
  running.push(app)
  await app.loop.ready
  return { stub, telegram: adapters.get('telegram')! }
}

/** Deliver `text` from `sender` and wait for the reply count to grow by one. */
async function say(telegram: FakeAdapter, text: string, sender: string): Promise<string> {
  const before = telegram.sent.length
  await telegram.deliver(messageEvent('telegram', text, sender))
  await waitFor(() => telegram.sent.length === before + 1, 15_000, `the reply to ${text}`)
  return telegram.sent.at(-1)!.text
}

/** The SDK writes a turn's records just after its reply; the test reads only once they are written. */
const written = (agentId: string): Promise<void> => whenTranscriptWritten(agentId, withCwdMutex)

/** The agent id of a Telegram DM session at a generation, under the default `per-channel-peer` scope. */
const agentIdOf = (sender: string, generation: number): string =>
  agentIdFor(sessionKeyFor(messageEvent('telegram', '', sender), { dmScope: 'per-channel-peer', peerLinks: new Map() }), generation)

describe('/fork over the real SDK', () => {
  it('continues in a session that starts with the history, leaving the original transcript as it was', { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    const { stub, telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace })
    const sender = 'forker'
    const sessionDir = join(workspace, '.loopclaw')

    await say(telegram, 'the codeword is QUOKKA', sender)
    const original = { sessionDir, cwd: workspace, agentId: agentIdOf(sender, 0) }
    await written(original.agentId)
    const before = readFileSync(transcriptFileOf(original), 'utf8')
    const forked = await say(telegram, '/fork', sender)
    await say(telegram, 'what is the codeword?', sender)

    expect(forked).toBe('Forked this conversation with its 2 messages. From here on you are talking in the fork; the original was not changed.')
    expect(stub.userTexts(stub.requests.at(-1)!)).toEqual(['the codeword is QUOKKA', 'what is the codeword?'])
    await written(agentIdOf(sender, 1))
    expect(readFileSync(transcriptFileOf(original), 'utf8')).toBe(before)
    const fork = await readSessionMessages({ sessionId: agentIdOf(sender, 1), cwd: workspace, sessionDir })
    expect(fork.map((message) => message.text)).toEqual(['the codeword is QUOKKA', 'reply 1', 'what is the codeword?', 'reply 2'])
  })

  it('forks a session whose transcript is kept only while it is open (LOOPCLAW_TRANSCRIPTS off)', { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    const { stub, telegram } = await startOverStub({ LOOPCLAW_WORKSPACE: workspace })
    const sender = 'transient-forker'

    await say(telegram, 'remember HERON', sender)
    expect(await say(telegram, '/fork', sender)).toContain('with its 2 messages')
    await say(telegram, 'what did I ask you to remember?', sender)

    expect(stub.userTexts(stub.requests.at(-1)!)).toEqual(['remember HERON', 'what did I ask you to remember?'])
  })

  it('has nothing to fork before the first message', { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    const { stub, telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace })

    expect(await say(telegram, '/fork', 'empty-forker')).toBe('There is nothing to fork yet: this conversation has no message.')
    expect(stub.requests).toHaveLength(0)
  })
})

describe('/btw and /export over the real SDK', () => {
  it('answers a side question with the conversation as context and adds nothing to the conversation', { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    const { stub, telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace })
    const sender = 'asker'
    const sessionDir = join(workspace, '.loopclaw')

    await say(telegram, 'we are going to Lisbon', sender)
    const answer = await say(telegram, '/btw which city?', sender)
    await say(telegram, 'and when?', sender)

    expect(answer).toBe('reply 2')
    const aside = stub.requests[1]!
    expect(stub.userTexts(aside)).toHaveLength(1)
    expect(stub.userTexts(aside)[0]).toContain('You: we are going to Lisbon')
    expect(stub.userTexts(aside)[0]).toContain('Side question: which city?')
    expect(stub.userTexts(stub.requests.at(-1)!)).toEqual(['we are going to Lisbon', 'and when?'])
    await written(agentIdOf(sender, 0))
    const messages = await readSessionMessages({ sessionId: agentIdOf(sender, 0), cwd: workspace, sessionDir })
    expect(messages.map((message) => message.text)).toEqual(['we are going to Lisbon', 'reply 1', 'and when?', 'reply 3'])
  })

  it("writes the SDK's transcript of the conversation as an HTML file in the workspace", { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    writeFileSync(join(workspace, 'SOUL.md'), 'PERSONA-FOR-EXPORT')
    const { telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_OWNERS: 'telegram:exporter' })

    await say(telegram, 'first message', 'exporter')
    const exported = await say(telegram, '/export', 'exporter')

    const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.\nSystem prompt: [1-9]\d* chars\. Tools: [1-9]\d*\.$/.exec(exported)?.[1]
    expect(path, exported).toBeDefined()
    const html = readFileSync(join(workspace, path!), 'utf8')
    expect(html).toMatch(/class="message user"><p class="speaker">You<\/p><p class="text">first message<\/p>/)
    expect(html).toMatch(/class="message assistant"><p class="speaker">Assistant<\/p><p class="text">reply 1<\/p>/)
    expect(html).toMatch(/<h2>System prompt<\/h2><pre>[^<]*PERSONA-FOR-EXPORT/)
    expect(html).toMatch(/<h2>Tools \([1-9]\d*\)<\/h2><details><summary>/)
  })

  it("writes the SDK's transcript as JSONL trajectory events, opening with the session's system prompt and tools", { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    writeFileSync(join(workspace, 'SOUL.md'), 'PERSONA-FOR-TRAJECTORY')
    const { telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_OWNERS: 'telegram:tracer' })

    await say(telegram, 'first message', 'tracer')
    const exported = await say(telegram, '/export-trajectory', 'tracer')

    const path = /^Exported the trajectory of this conversation \(3 events from 2 messages\) to (loopclaw-trajectory-[0-9T-]+\.jsonl) in the workspace\.\n/.exec(exported)?.[1]
    expect(path, exported).toBeDefined()
    const events = readFileSync(join(workspace, path!), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; sessionId: string; data: { systemPrompt?: string; tools?: unknown[] } })
    expect(events.map((event) => event.type)).toEqual(['context.compiled', 'user.message', 'assistant.message'])
    expect(events[0]!.sessionId).toBe(agentIdOf('tracer', 0))
    expect(events[0]!.data.systemPrompt).toContain('PERSONA-FOR-TRAJECTORY')
    expect(events[0]!.data.tools!.length).toBeGreaterThan(0)
  })
})

describe('/allowlist over the real access policy', () => {
  it('lets a sender an owner added talk to the assistant, and writes the entry to the state directory', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const env = {
      LOOPCLAW_TRANSCRIPTS: 'on',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:boss',
      LOOPCLAW_DM_POLICY: 'allowlist',
    }
    const { telegram } = await startOverStub(env)

    const refused = await say(telegram, 'hello', 'guest')
    const added = await say(telegram, '/allowlist add guest', 'boss')
    const answered = await say(telegram, 'hello again', 'guest')

    expect(refused).toBe('This assistant answers its owner only.')
    expect(added).toBe('Allowed telegram:guest in direct messages.')
    expect(answered).toBe('reply 1')
    expect(JSON.parse(readFileSync(join(state, 'allowlist.json'), 'utf8'))).toEqual({ version: 2, dm: ['telegram:guest'], group: [] })
  })
})

describe('/loop over the real scheduler', () => {
  it('runs the prompt on the next minute and delivers the answer to the chat that started it', { timeout: 90_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { stub, telegram } = await startOverStub({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:looper',
      LOOPCLAW_DM_POLICY: 'allowlist',
    })

    const started = await say(telegram, '/loop 1m say the time', 'looper')
    const before = telegram.sent.length
    await waitFor(() => telegram.sent.length > before, 75_000, 'the scheduled answer')
    const stopped = await say(telegram, '/loop stop all', 'looper')

    expect(started).toMatch(/^Started loop loop-[0-9a-f]{6}: every 1m I will answer "say the time" here\./)
    expect(telegram.sent[before]!.text).toBe('reply 1')
    expect(telegram.sent[before]!.channel.id).toBe(messageEvent('telegram', '', 'looper').channel.id)
    expect(stub.userTexts(stub.requests[0]!).at(-1)).toContain('say the time')
    expect(stopped).toBe('Stopped 1 loop.')
  })
})
