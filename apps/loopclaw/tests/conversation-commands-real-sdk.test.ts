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
import type { MessageEvent } from 'loopzero-gateway'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../src/composition.js'
import { agentIdFor } from '../src/sessions/session-agents.js'
import { sessionKeyFor } from '../src/sessions/session-key.js'
import type { RunningLoopClaw } from '../src/composition.js'
import type { PlatformBuild } from '../src/channels/channel-loop.js'
import type { ConfiguredPlatform } from '../src/channels/platforms.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { FakeAdapter, messageEvent, waitFor } from './fakes.js'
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

async function startOverStub(env: Record<string, string>, stubOptions?: Parameters<typeof startModelStub>[0]) {
  const stub = await startModelStub(stubOptions)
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

/** The app over the stub with two Telegram bot accounts, the default one and `alerts`. */
async function startTwoTelegramAccounts(env: Record<string, string>) {
  const stub = await startModelStub()
  stubs.push(stub)
  const adapters = new Map<string, FakeAdapter>()
  const builders = (configured: readonly ConfiguredPlatform[]): PlatformBuild[] =>
    configured.map(({ platform, account }) => ({
      platform,
      ...(account === undefined ? {} : { account }),
      build: () => {
        const adapter = new FakeAdapter(platform)
        adapters.set(account === undefined ? platform : `${platform}@${account}`, adapter)
        return adapter
      },
    }))
  const app = await startLoopClaw({
    env: { ...OPEN_DMS, LOOPCLAW_MEMORY: 'off', OPENROUTER_API_KEY: STUB_KEY, LOOPCLAW_TELEGRAM_TOKEN__ALERTS: 'telegram-alerts-token-value', ...env },
    agentFactory: () => {
      throw new Error('the /control factory must not build a chat agent')
    },
    getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'openai/stub', url: stub.url } }),
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
  })
  running.push(app)
  await app.loop.ready
  return { personal: adapters.get('telegram')!, alerts: adapters.get('telegram@alerts')! }
}

/** Deliver `text` from `sender` and wait for the reply count to grow by one. */
async function say(telegram: FakeAdapter, text: string, sender: string): Promise<string> {
  const before = telegram.sent.length
  await telegram.deliver(messageEvent(telegram.platform, text, sender))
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

  it("writes the SDK's transcript as a trajectory folder, each event at the time its record was written", { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    writeFileSync(join(workspace, 'SOUL.md'), 'PERSONA-FOR-TRAJECTORY')
    const { telegram } = await startOverStub({ LOOPCLAW_TRANSCRIPTS: 'on', LOOPCLAW_WORKSPACE: workspace, LOOPCLAW_OWNERS: 'telegram:tracer' })
    const before = Date.now()

    await say(telegram, 'first message', 'tracer')
    const exported = await say(telegram, '/export-trajectory', 'tracer')
    const after = Date.now()

    const folder = /^Exported the trajectory of this conversation \(3 events from 2 messages\) to the folder (trajectory-exports\/loopclaw-trajectory-[\w-]+) in the workspace\.\n/.exec(exported)?.[1]
    expect(folder, exported).toBeDefined()
    const manifest = JSON.parse(readFileSync(join(workspace, folder!, 'manifest.json'), 'utf8')) as { eventCount: number; leafId: string; warnings?: unknown }
    expect(manifest).toMatchObject({ eventCount: 3, leafId: 'message-2' })
    expect(manifest.warnings).toBeUndefined()
    const events = readFileSync(join(workspace, folder!, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; sessionId: string; ts?: string; data: { systemPrompt?: string; tools?: unknown[] } })
    expect(events.map((event) => event.type)).toEqual(['context.compiled', 'user.message', 'assistant.message'])
    expect(events[0]!.sessionId).toBe(agentIdOf('tracer', 0))
    expect(events[0]!.data.systemPrompt).toContain('PERSONA-FOR-TRAJECTORY')
    expect(events[0]!.data.tools!.length).toBeGreaterThan(0)
    for (const event of events.slice(1)) {
      const time = Date.parse(event.ts ?? '')
      expect(time).toBeGreaterThanOrEqual(before)
      expect(time).toBeLessThanOrEqual(after)
    }
    const artifacts = JSON.parse(readFileSync(join(workspace, folder!, 'artifacts.json'), 'utf8')) as Record<string, unknown>
    const prompts = JSON.parse(readFileSync(join(workspace, folder!, 'prompts.json'), 'utf8')) as Record<string, unknown>
    expect(artifacts).toMatchObject({ sessionId: agentIdOf('tracer', 0), assistantTexts: ['reply 1'], finalPromptText: 'first message' })
    expect(prompts).toMatchObject({ submittedPrompts: ['first message'], latestSubmittedPrompt: 'first message' })
    expect(String(prompts.system)).toContain('PERSONA-FOR-TRAJECTORY')
  })
})

describe('/tts preferences through startLoopClaw', () => {
  it("summarizes a text over the limit aside on the real SDK and speaks it with the chosen persona's voice", { timeout: 30_000 }, async () => {
    const { workspace } = freshRoot()
    const realFetch = globalThis.fetch
    const speech: { url: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url instanceof Request ? url.url : url)
      if (!target.includes('/audio/speech') && !target.includes('api.openai.com')) return realFetch(url, init)
      speech.push({ url: target, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return new Response('mp3-bytes')
    })
    try {
      const { telegram } = await startOverStub(
        {
          LOOPCLAW_TRANSCRIPTS: 'on',
          LOOPCLAW_WORKSPACE: workspace,
          LOOPCLAW_OWNERS: 'telegram:speaker',
          LOOPCLAW_VOICE_OPENAI_API_KEY: ['audio', 'key', 'value'].join('-'),
          LOOPCLAW_TTS_PERSONAS: JSON.stringify({ narrator: { label: 'Narrator', providers: { openai: { voice: 'onyx' } } } }),
        },
        { reply: () => 'Short harbor summary.' },
      )
      const long = 'The harbor opens at dawn and closes at dusk. '.repeat(10).trim()

      const chosen = await say(telegram, '/tts persona narrator', 'speaker')
      await say(telegram, '/tts limit 100', 'speaker')
      await say(telegram, `/tts audio ${long}`, 'speaker')

      expect(chosen).toBe('Speech persona: narrator.')
      expect(speech).toHaveLength(1)
      expect(speech[0]!.body).toMatchObject({ input: 'Short harbor summary.', voice: 'onyx' })
    } finally {
      vi.unstubAllGlobals()
    }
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
    expect(JSON.parse(readFileSync(join(state, 'allowlist.json'), 'utf8'))).toEqual({
      version: 3,
      dm: [],
      group: [],
      accounts: { default: { dm: ['telegram:guest'], group: [] } },
    })
  })

  it('admits a sender an owner added with --account on that bot account alone', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { personal, alerts } = await startTwoTelegramAccounts({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:account-boss',
      LOOPCLAW_DM_POLICY: 'allowlist',
    })

    const added = await say(personal, '/allowlist add account-guest --account alerts', 'account-boss')
    const onAlerts = await say(alerts, 'hello', 'account-guest')
    const onPersonal = await say(personal, 'hello', 'account-guest')

    expect(added).toBe('Allowed telegram:account-guest in direct messages on account alerts.')
    expect(onAlerts).toBe('reply 1')
    expect(onPersonal).toBe('This assistant answers its owner only.')
  })

  it('pairs a sender in the pairing store with --store, who then talks to the assistant', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { telegram } = await startOverStub({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:store-boss',
      LOOPCLAW_DM_POLICY: 'pairing',
    })

    const paired = await say(telegram, '/allowlist add store-guest --store', 'store-boss')
    const answered = await say(telegram, 'hello', 'store-guest')

    expect(paired).toBe('Paired telegram:store-guest in the pairing store: direct messages.')
    expect(answered).toBe('reply 1')
  })

  it('pairs a sender on one bot account with --store --account, and removes that pairing with --store', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { personal, alerts } = await startTwoTelegramAccounts({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:store-account-boss',
      LOOPCLAW_DM_POLICY: 'allowlist',
    })

    const paired = await say(personal, '/allowlist add store-account-guest --store --account alerts', 'store-account-boss')
    const onAlerts = await say(alerts, 'hello', 'store-account-guest')
    const onPersonal = await say(personal, 'hello', 'store-account-guest')
    const removed = await say(personal, '/allowlist remove store-account-guest --store --account alerts', 'store-account-boss')
    const afterRemoval = await say(alerts, 'hello again', 'store-account-guest')

    expect(paired).toBe('Paired telegram:store-account-guest in the pairing store: direct messages on account alerts.')
    expect(onAlerts).toBe('reply 1')
    expect(onPersonal).toBe('This assistant answers its owner only.')
    expect(removed).toBe('Removed the pairing of telegram:store-account-guest from direct messages on account alerts.')
    expect(afterRemoval).toBe('This assistant answers its owner only.')
  })

  it('lists the name a refused sender wrote with under --resolve', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { telegram } = await startOverStub({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:resolve-boss',
      LOOPCLAW_DM_POLICY: 'allowlist',
    })
    const before = telegram.sent.length
    await telegram.deliver({ ...messageEvent('telegram', 'hello', 'named-guest'), sender: { id: 'named-guest', displayName: 'Grace Hopper' } } as MessageEvent)
    await waitFor(() => telegram.sent.length === before + 1, 15_000, 'the refusal')

    await say(telegram, '/allowlist add named-guest', 'resolve-boss')
    const listed = await say(telegram, '/allowlist --resolve', 'resolve-boss')

    expect(listed).toContain('Direct messages: telegram:named-guest (Grace Hopper)')
  })
})

/** A Slack adapter whose `getApp()` is Bolt's as the published adapter exposes it, answering `users.info`. */
class SlackWithUsers extends FakeAdapter {
  readonly asked: string[] = []
  constructor() {
    super('slack')
  }
  getApp() {
    return {
      client: {
        users: {
          info: (args: { user: string }) => {
            this.asked.push(args.user)
            return Promise.resolve({ ok: true, user: { id: args.user, name: 'ada', real_name: 'Ada Lovelace', profile: { display_name: '' } } })
          },
        },
      },
    }
  }
}

describe('/allowlist --resolve against the platform', () => {
  it('asks Slack for the name of a listed sender through the started adapter', { timeout: 30_000 }, async () => {
    const { workspace, state } = freshRoot()
    const stub = await startModelStub()
    stubs.push(stub)
    const slack = new SlackWithUsers()
    const { builders } = fakeBuilders({ slack })
    const app = await startLoopClaw({
      env: {
        ...OPEN_DMS,
        LOOPCLAW_MEMORY: 'off',
        OPENROUTER_API_KEY: STUB_KEY,
        LOOPCLAW_SLACK_BOT_TOKEN: 'slack-bot-token-value',
        LOOPCLAW_SLACK_APP_TOKEN: 'slack-app-token-value',
        LOOPCLAW_WORKSPACE: workspace,
        LOOPCLAW_STATE_DIR: state,
        LOOPCLAW_OWNERS: 'slack:UBOSS',
        LOOPCLAW_DM_POLICY: 'allowlist',
      },
      agentFactory: () => {
        throw new Error('the /control factory must not build a chat agent')
      },
      getOrCreate: (id, options) => Agent.getOrCreate(id, { ...options, model: { id: 'openai/stub', url: stub.url } }),
      builders,
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [capturingStream()],
    })
    running.push(app)
    await app.loop.ready

    await say(slack, '/allowlist add U42', 'UBOSS')
    const listed = await say(slack, '/allowlist --resolve', 'UBOSS')

    expect(slack.asked).toEqual(['U42'])
    expect(listed).toContain('Direct messages: slack:U42 (Ada Lovelace)')
    expect(listed).toContain('Names: asked slack.')
  })
})

describe('/loop over the real scheduler', () => {
  /** How far before a minute boundary the clock is set: room for the `/loop` reply to land first. */
  const LEAD_MS = 5_000

  // The clock is moved, not waited for. `/loop 1m` is the cron `* * * * *` on the SDK's croner timer,
  // so over the wall clock this test waited up to a whole minute for the boundary and then for the
  // run, against a 75 s bound it overran under load (CI run 48888892561). `Date` alone is faked and
  // keeps running at real speed from LEAD_MS before a boundary: croner reads that clock and arms a
  // real timer for the rest, the run and its delivery are the real ones, and the test lasts seconds.
  it('runs the prompt on the next minute and delivers the answer to the chat that started it', { timeout: 60_000 }, async () => {
    const { workspace, state } = freshRoot()
    const { stub, telegram } = await startOverStub({
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_OWNERS: 'telegram:looper',
      LOOPCLAW_DM_POLICY: 'allowlist',
    })

    const boundary = (Math.floor(Date.now() / 60_000) + 2) * 60_000
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    try {
      vi.setSystemTime(boundary - LEAD_MS)
      const started = await say(telegram, '/loop 1m say the time', 'looper')
      const before = telegram.sent.length
      const startedAt = Date.now()
      await waitFor(() => telegram.sent.length > before, LEAD_MS + 20_000, 'the scheduled answer')
      const answeredAt = Date.now()
      const stopped = await say(telegram, '/loop stop all', 'looper')

      expect(startedAt, 'the loop started before the boundary it is due at').toBeLessThan(boundary)
      expect(answeredAt, 'the answer came at the minute, not before it').toBeGreaterThanOrEqual(boundary)
      expect(started).toMatch(/^Started loop loop-[0-9a-f]{6}: every 1m I will answer "say the time" here\./)
      expect(telegram.sent[before]!.text).toBe('reply 1')
      expect(telegram.sent[before]!.channel.id).toBe(messageEvent('telegram', '', 'looper').channel.id)
      expect(stub.userTexts(stub.requests[0]!).at(-1)).toContain('say the time')
      expect(stopped).toBe('Stopped 1 loop.')
    } finally {
      vi.useRealTimers()
    }
  })
})
