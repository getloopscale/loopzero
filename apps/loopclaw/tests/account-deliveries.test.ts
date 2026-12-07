import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, MessageEvent, PlatformName } from 'loopzero-gateway'
import { channelKey, withAccount } from 'loopzero-host/channel-accounts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnAgent } from '../src/agent-port.js'
import { parseAuthorizationPolicy } from '../src/authorization/policy.js'
import { requireGroupPlatformsConfigured } from '../src/composition.js'
import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { TurnAgent as ReplyTurnAgent } from '../src/channels/reply-handler.js'
import { openSessionFeatures, readSessionFeatureSettings, type FeatureChatSessions } from '../src/sessions/session-features.js'
import { startMcpEvents, type McpEvents } from '../src/triggers/mcp-events.js'
import { readMcpEventsSettings } from '../src/triggers/mcp-events-settings.js'
import { createTriggerRoute } from '../src/triggers/trigger-route.js'
import { readEmailTriggerSettings, readTriggerSettings } from '../src/triggers/trigger-settings.js'
import { FakeAdapter, FakeAgent, assistant, finished, messageEvent, waitFor, noStream } from './fakes.js'
import { fakeMcpEventsServer, type FakeMcpEventsServer } from './mcp-events-fake-server.js'

/**
 * OC-81: every chat reference that outlives the turn names the account that owns the chat, so a
 * snooze reminder, a created session, a trigger or MCP-event delivery and a broadcast group leave
 * through that account. A reference with no account (written before accounts existed, or naming
 * none) means the platform's default account. E-mail is out: its trigger takes no account.
 */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-account-deliveries-'))
  roots.push(dir)
  return dir
}

/** One FakeAdapter per account of telegram, and an `adapterFor` over them. */
function accountAdapters() {
  const adapters = new Map<string, FakeAdapter>([
    ['telegram', new FakeAdapter('telegram')],
    ['telegram@alerts', new FakeAdapter('telegram')],
  ])
  const adapterFor = (platform: string, account?: string) => adapters.get(channelKey(platform, account))
  return { adapters, adapterFor, personal: adapters.get('telegram')!, alerts: adapters.get('telegram@alerts')! }
}

function features(env: Record<string, string>, workspace: string, handled: MessageEvent[] = []) {
  const { adapterFor, personal, alerts } = accountAdapters()
  const keyOf = (event: MessageEvent): string => `${channelKey(event.platform, (event as { account?: string }).account)}:${event.channel.id}`
  const sessions: FeatureChatSessions = {
    keyOf,
    reset: () => Promise.resolve(),
    sessionIdOf: (event) => `loopclaw-${keyOf(event)}-g1`,
    rebuildKey: () => undefined,
    isOwner: (event) => event.sender.id === 'owner-1',
  }
  const opened = openSessionFeatures({
    settings: readSessionFeatureSettings({ LOOPCLAW_OWNERS: 'telegram:owner-1', ...env }),
    workspace,
    sessions,
    adapterFor,
    handler: () => async (event) => void handled.push(event),
    secrets: [],
    incognito: false,
    write: () => undefined,
  })
  return { features: opened, personal, alerts, handled }
}

describe('snooze reminders through the owning account', () => {
  it('stores the account of the chat a /snooze came from', async () => {
    const { features: opened } = features({ LOOPCLAW_SESSION_TOOLS: 'on' }, tempDir())
    const event = withAccount(messageEvent('telegram', '/snooze 2h call the bank', 'owner-1'), 'alerts')
    const ctx: GatewayContext = { stream: noStream, event, reply: async () => ({ ok: true, messageId: 'r' }) }
    await opened.wrap(async () => undefined)(event, ctx)
    expect(opened.snoozes.list().map((snooze) => snooze.chat)).toEqual([
      { platform: 'telegram', channelId: 'telegram-channel-owner-1', channelType: 'dm', account: 'alerts' },
    ])
    opened.stop()
  })

  it('sends a stored reminder through its account, and one stored before accounts existed through the default account', async () => {
    const workspace = tempDir()
    mkdirSync(join(workspace, '.loopclaw'), { recursive: true })
    const due = Date.now() - 1000
    writeFileSync(
      join(workspace, '.loopclaw', 'snoozes.json'),
      JSON.stringify({
        version: 1,
        snoozes: [
          { sessionKey: 'old', chat: { platform: 'telegram', channelId: 'c-old', channelType: 'dm' }, until: due, requestedAt: due - 1 },
          { sessionKey: 'new', chat: { platform: 'telegram', channelId: 'c-new', channelType: 'dm', account: 'alerts' }, until: due, requestedAt: due - 1 },
        ],
      }),
    )
    const { features: opened, personal, alerts } = features({ LOOPCLAW_SESSION_TOOLS: 'on' }, workspace)
    opened.start()
    await waitFor(() => personal.sent.length === 1 && alerts.sent.length === 1, 3000, 'both reminders')
    expect(personal.sent[0]!.channel.id).toBe('c-old')
    expect(alerts.sent[0]!.channel.id).toBe('c-new')
    opened.stop()
  })
})

describe('sessions_create in a chat of a labelled account', () => {
  it('reads <platform>@<account> in LOOPCLAW_SESSION_CHATS and starts the session as that account received it', async () => {
    const handled: MessageEvent[] = []
    const { features: opened } = features(
      { LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_SESSION_CHATS: 'telegram@alerts:group:-100200' },
      tempDir(),
      handled,
    )
    const create = opened.controlTools().find((tool) => tool.name === 'sessions_create')!
    const result = JSON.parse(String(await create.handler({ message: 'Draft the agenda', platform: 'telegram', account: 'alerts', channelType: 'group', channelId: '-100200' }))) as Record<string, unknown>
    expect(result).toMatchObject({ ok: true, chat: 'telegram@alerts:group:-100200', runStarted: true })
    await vi.waitFor(() => expect(handled.map((event) => (event as { account?: string }).account)).toEqual(['alerts']))
  })
})

const SECRET = 'trigger-secret-0123'

describe('trigger deliveries through the owning account', () => {
  it('reads <platform>@<account>:<chat> as a trigger reply target, and a target with no account as the default one', () => {
    const env = {
      LOOPCLAW_TRIGGERS: 'ci,cd',
      LOOPCLAW_TRIGGER_CI_SECRET: SECRET,
      LOOPCLAW_TRIGGER_CI_REPLY_TO: 'telegram@alerts:42',
      LOOPCLAW_TRIGGER_CD_SECRET: SECRET,
      LOOPCLAW_TRIGGER_CD_REPLY_TO: 'telegram:43',
    }
    const configured = ['telegram', 'telegram@alerts'] as never
    expect(readTriggerSettings(env, configured).map((trigger) => trigger.replyTo)).toEqual([
      { platform: 'telegram', account: 'alerts', channelId: '42' },
      { platform: 'telegram', channelId: '43' },
    ])
    expect(() => readTriggerSettings({ ...env, LOOPCLAW_TRIGGER_CI_REPLY_TO: 'telegram@work:42' }, configured)).toThrow(/names telegram@work, which is not configured/)
  })

  it('leaves the e-mail trigger without accounts', () => {
    expect(() =>
      readEmailTriggerSettings({ LOOPCLAW_EMAIL_TRIGGER_REPLY_TO: 'telegram@alerts:42' }, ['email', 'telegram', 'telegram@alerts'] as never),
    ).toThrow(/takes no account/)
  })

  it('sends the run answer through the account of its reply target', async () => {
    const { adapterFor, personal, alerts } = accountAdapters()
    const route = createTriggerRoute({
      trigger: { name: 'ci', secret: SECRET, replyTo: { platform: 'telegram' as PlatformName, account: 'alerts', channelId: '42' } },
      adapterFor,
      withAgent: async (work) => work(new FakeAgent({ frames: [assistant('build is green'), finished()] }) as unknown as TurnAgent),
      write: () => undefined,
    })
    const body = '{"ref":"main"}'
    const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`
    const response = await route.handle(new Request('http://localhost/hooks/ci', { method: 'POST', headers: { 'x-hub-signature-256': signature }, body }))
    expect(response.status).toBe(202)
    await waitFor(() => alerts.sent.length === 1, 5000, 'the trigger reply')
    expect(personal.sent).toEqual([])
  })
})

describe('MCP event deliveries through the owning account', () => {
  let server: FakeMcpEventsServer | undefined
  let events: McpEvents | undefined
  afterEach(async () => {
    await events?.stop()
    await server?.close()
  })

  it('reads an account in LOOPCLAW_MCP_EVENTS_REPLY_TO and posts the outcome through it', async () => {
    const servers = { feed: { url: 'http://127.0.0.1:1/mcp' } } as never
    const settings = readMcpEventsSettings({ LOOPCLAW_MCP_EVENTS_REPLY_TO: 'telegram@alerts:42' }, ['telegram', 'telegram@alerts'] as never, servers)
    expect(settings?.replyTo).toEqual({ platform: 'telegram', account: 'alerts', channelId: '42' })
    server = await fakeMcpEventsServer()
    const { adapterFor, personal, alerts } = accountAdapters()
    events = await startMcpEvents({
      settings: { replyTo: settings!.replyTo, servers: [{ name: 'feed', server: { url: server.url } }] },
      adapterFor,
      withAgent: async (work) => work(new FakeAgent({ frames: [assistant('A deploy finished.'), finished()] }) as unknown as TurnAgent),
      write: () => undefined,
    })
    expect(await server.emit({ type: 'deploy' })).toBe(200)
    await waitFor(() => alerts.sent.length === 2, 3000, 'both messages')
    expect(personal.sent).toEqual([])
  })
})

describe('broadcast groups across accounts', () => {
  it('reads <platform>@<account>:<chat> members and forwards the answer through the member account', async () => {
    const policy = parseAuthorizationPolicy({
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'open',
      LOOPCLAW_BROADCAST_GROUPS: 'home=telegram:tg-chat,telegram@alerts:alerts-chat',
    })
    expect(policy.broadcastGroups[0]!.members).toEqual([
      { platform: 'telegram', channelId: 'tg-chat' },
      { platform: 'telegram', account: 'alerts', channelId: 'alerts-chat' },
    ])
    expect(() => requireGroupPlatformsConfigured(policy, ['telegram'])).toThrow(/names telegram@alerts, which is not configured/)
    const { adapterFor, personal, alerts } = accountAdapters()
    const handler = createReplyHandler({
      reset: async () => undefined,
      withAgent: async (_event, work) =>
        work({ agent: new FakeAgent({ frames: [assistant('the answer'), finished()] }) as unknown as ReplyTurnAgent, agentId: 'a-1', release: () => undefined }),
      broadcast: { groups: policy.broadcastGroups, adapterFor, write: () => undefined },
    })
    const event = { ...messageEvent('telegram', 'question', 'owner'), channel: { id: 'tg-chat', type: 'group' } } as MessageEvent
    await handler(event, { stream: noStream, event, reply: (text) => personal.sendMessage({ channel: event.channel, text }) })
    expect(alerts.sent.map((message) => [message.channel.id, message.text])).toEqual([['alerts-chat', 'the answer']])
  })
})
