import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { BasePlatformAdapter, MessageEvent, PlatformName } from 'loopzero-gateway'
import { computeLineSignature } from 'loopzero-gateway-line'
import { withAccount } from 'loopzero-host/channel-accounts'
import { describe, expect, it } from 'vitest'

import { adapterBuilders } from '../src/channels/adapter-factory.js'
import type { PlatformBuild } from '../src/channels/channel-loop.js'
import { resolvePlatforms } from '../src/channels/platforms.js'
import type { ConfiguredPlatform } from '../src/channels/platforms.js'
import { composeLoopClaw } from '../src/composition.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { openSyntheticChannel, qaRoutesFirst } from '../src/qa/qa-wiring.js'
import type { TurnAgent } from '../src/control-plane/turn.js'
import { readAgentRouter } from '../src/routing/routing-env.js'
import { sessionKeyFor } from '../src/sessions/session-key.js'
import { FakeAdapter, FakeAgent, assistant, finished, messageEvent, waitFor } from './fakes.js'
import { offline } from './webhook-fixtures.js'
import { createWebhookRouter, webhookAccountOf, webhookPlatformOf, type WebhookRoute } from 'loopzero-host/event-bridge'

/**
 * OC-81: several accounts of one platform. A labelled set of a platform's variables
 * (`LOOPCLAW_TELEGRAM_TOKEN__ALERTS`) is one more account; each account gets its own adapter, its
 * inbound events carry the account, `LOOPCLAW_ROUTES` binds `<platform>@<account>`, the reply leaves
 * through the receiving account and the sessions are kept apart.
 */
const unusedAgent: TurnAgent = { send: () => Promise.reject(new Error('not used')) }

function workspace(persona: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-accounts-'))
  writeFileSync(join(dir, 'SOUL.md'), persona)
  return dir
}

function refusal(run: () => unknown): LoopClawConfigError {
  try {
    run()
  } catch (error) {
    if (error instanceof LoopClawConfigError) return error
    throw error
  }
  throw new Error('not refused')
}

describe('labelled platform accounts', () => {
  it('configures one more account per labelled set of a platform variables, after the default one', () => {
    const resolved = resolvePlatforms({
      LOOPCLAW_TELEGRAM_TOKEN: 'token-default',
      LOOPCLAW_TELEGRAM_TOKEN__ALERTS: 'token-alerts',
      LOOPCLAW_TELEGRAM_TOKEN__WORK: 'token-work',
    })
    const telegram = resolved.configured.filter((entry) => entry.platform === 'telegram')
    expect(telegram).toEqual([
      { platform: 'telegram', settings: { token: 'token-default' } },
      { platform: 'telegram', account: 'alerts', settings: { token: 'token-alerts' } },
      { platform: 'telegram', account: 'work', settings: { token: 'token-work' } },
    ])
    expect(resolved.secrets).toEqual(expect.arrayContaining(['token-default', 'token-alerts', 'token-work']))
  })

  it('runs a labelled account without the default one, from its own variables only', () => {
    const resolved = resolvePlatforms({ LOOPCLAW_SLACK_BOT_TOKEN__WORK: 'xoxb', LOOPCLAW_SLACK_APP_TOKEN__WORK: 'xapp', LOOPCLAW_SLACK_APP_TOKEN: 'shared' })
    expect(resolved.configured.filter((entry) => entry.platform === 'slack')).toEqual([
      { platform: 'slack', account: 'work', settings: { botToken: 'xoxb', appToken: 'xapp' } },
    ])
    expect(resolved.skipped.find((entry) => entry.platform === 'slack')?.missing).toEqual(['LOOPCLAW_SLACK_BOT_TOKEN'])
  })

  it('refuses a labelled set that lacks a variable, naming the labelled variable and never a value', () => {
    const error = refusal(() => resolvePlatforms({ LOOPCLAW_SLACK_BOT_TOKEN__WORK: 'xoxb-secret-value' }))
    expect(error.variable).toBe('LOOPCLAW_SLACK_APP_TOKEN__WORK')
    expect(error.message).toBe('slack@work is missing LOOPCLAW_SLACK_APP_TOKEN__WORK')
  })

  it('configures a labelled account of a webhook platform from its own signing secret', () => {
    const resolved = resolvePlatforms({ LOOPCLAW_LINE_CHANNEL_SECRET__B: 's', LOOPCLAW_LINE_CHANNEL_ACCESS_TOKEN__B: 't' })
    expect(resolved.configured.filter((entry) => entry.platform === 'line')).toEqual([
      { platform: 'line', account: 'b', settings: { channelSecret: 's', channelAccessToken: 't' } },
    ])
  })

  it('refuses a labelled account of e-mail, and a malformed label', () => {
    expect(refusal(() => resolvePlatforms({ LOOPCLAW_EMAIL_ADDRESS__B: 'b@example.com' })).message).toMatch(/e-mail runs one account/)
    expect(refusal(() => resolvePlatforms({ LOOPCLAW_TELEGRAM_TOKEN__alerts: 't' })).variable).toBe('LOOPCLAW_TELEGRAM_TOKEN__alerts')
    expect(refusal(() => resolvePlatforms({ LOOPCLAW_TELEGRAM_TOKEN__DEFAULT: 't' })).variable).toBe('LOOPCLAW_TELEGRAM_TOKEN__DEFAULT')
  })

  it('keeps a labelled Baileys account paired in its own session directory', () => {
    const resolved = resolvePlatforms({
      LOOPCLAW_STATE_DIR: '/state',
      LOOPCLAW_WHATSAPP_BACKEND: 'baileys',
      LOOPCLAW_WHATSAPP_BACKEND__BIZ: 'baileys',
    })
    expect(resolved.configured.filter((entry) => entry.platform === 'whatsapp')).toEqual([
      { platform: 'whatsapp', settings: { sessionDir: '/state/whatsapp-session' } },
      { platform: 'whatsapp', account: 'biz', settings: { sessionDir: '/state/whatsapp-session-biz' } },
    ])
  })
})

describe('account routes and sessions', () => {
  it('reads <platform>@<account>=<agent> from LOOPCLAW_ROUTES with OpenClaw precedence', () => {
    const router = readAgentRouter(
      { LOOPCLAW_AGENTS: 'ops=/w/ops,vip=/w/vip,any=/w/any', LOOPCLAW_ROUTES: 'telegram@alerts=ops,telegram@*:boss=vip,telegram@*=any,telegram=main' },
      '/w/main',
    )!
    expect(router.route({ platform: 'telegram', account: 'alerts', peer: 'eve' }).id).toBe('ops')
    expect(router.route({ platform: 'telegram', account: 'alerts', peer: 'boss' }).id).toBe('vip')
    expect(router.route({ platform: 'telegram', peer: 'eve' }).id).toBe('main')
    expect(router.route({ platform: 'telegram', account: 'other', peer: 'eve' }).id).toBe('any')
    expect(() => readAgentRouter({ LOOPCLAW_AGENTS: 'ops=/w/ops', LOOPCLAW_ROUTES: 'telegram@Alerts=ops' }, '/w/main')).toThrow(/@<account>/)
  })

  it('keys a labelled account conversation apart from the default account one, and labels per-account DMs with the account', () => {
    const dm = messageEvent('telegram', 'hi', 'u1')
    const alertsDm = withAccount(dm, 'alerts')
    const group = { ...dm, channel: { id: 'G-1', type: 'group' } } as MessageEvent
    const alertsGroup = withAccount(group, 'alerts')
    const perChannel = { dmScope: 'per-channel-peer' as const, peerLinks: new Map<string, string>() }
    expect(sessionKeyFor(dm, perChannel)).toBe('telegram-dm-u1')
    expect(sessionKeyFor(alertsDm, perChannel)).toBe('telegram@alerts-dm-u1')
    expect(sessionKeyFor(group, perChannel)).toBe('telegram-grp-G_d1')
    expect(sessionKeyFor(alertsGroup, perChannel)).toBe('telegram@alerts-grp-G_d1')
    const perAccount = { dmScope: 'per-account-channel-peer' as const, peerLinks: new Map<string, string>(), accountLabel: 'home' }
    expect(sessionKeyFor(dm, perAccount)).toBe('telegram-dm-home-u1')
    expect(sessionKeyFor(alertsDm, perAccount)).toBe('telegram@alerts-dm-alerts-u1')
    // `main` still shares one DM conversation across every platform and account.
    expect(sessionKeyFor(alertsDm, { dmScope: 'main', peerLinks: new Map() })).toBe('main')
  })
})

describe('two accounts of one platform through the composition', () => {
  /** One FakeAdapter per configured account, by `<platform>` or `<platform>@<account>`. */
  function accountBuilders() {
    const adapters = new Map<string, FakeAdapter>()
    const builders = (configured: readonly ConfiguredPlatform[]): PlatformBuild[] =>
      configured.map(({ platform, account }) => ({
        platform,
        ...(account === undefined ? {} : { account }),
        build: () => {
          const adapter = new FakeAdapter(platform as PlatformName)
          adapters.set(account === undefined ? platform : `${platform}@${account}`, adapter)
          return adapter
        },
      }))
    return { adapters, builders }
  }

  it('routes the labelled account to its own agent and answers each message through the account that received it', async () => {
    const main = workspace('MAIN')
    const ops = workspace('OPS')
    const opened: { id: string; cwd: unknown }[] = []
    const { adapters, builders } = accountBuilders()
    const { loop, sessions } = composeLoopClaw({
      env: {
        LOOPCLAW_MODEL: 'test-model',
        OPENROUTER_API_KEY: 'k',
        LOOPCLAW_WORKSPACE: main,
        LOOPCLAW_PORT: '0',
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_OWNERS: 'telegram:owner',
        LOOPCLAW_DM_SCOPE: 'per-channel-peer',
        LOOPCLAW_TELEGRAM_TOKEN: 'token-default',
        LOOPCLAW_TELEGRAM_TOKEN__ALERTS: 'token-alerts',
        LOOPCLAW_AGENTS: `ops=${ops}`,
        LOOPCLAW_ROUTES: 'telegram@alerts=ops',
      },
      agentFactory: () => unusedAgent,
      getOrCreate: async (id, options) => {
        opened.push({ id, cwd: options.local?.cwd })
        return Object.assign(new FakeAgent({ frames: [assistant(`answer from ${id}`), finished()] }), { dispose: async () => undefined })
      },
      builders,
      write: () => undefined,
    })
    await loop.ready
    expect([...loop.startedAccounts.keys()].sort()).toEqual(['telegram', 'telegram@alerts'])
    const personal = adapters.get('telegram')!
    const alerts = adapters.get('telegram@alerts')!

    await alerts.deliver(messageEvent('telegram', 'hello', 'u1'))
    await waitFor(() => alerts.sent.length === 1, 2000, 'the alerts reply')
    await personal.deliver(messageEvent('telegram', 'hello', 'u1'))
    await waitFor(() => personal.sent.length === 1, 2000, 'the default reply')

    expect(opened).toHaveLength(2)
    expect(opened[0]).toMatchObject({ cwd: ops })
    expect(opened[0]!.id).toContain('telegram@alerts-dm-u1')
    expect(opened[1]).toMatchObject({ cwd: main })
    expect(opened[1]!.id).not.toContain('@alerts')
    expect(alerts.sent[0]!.text).toContain(opened[0]!.id)
    expect(personal.sent[0]!.text).toContain(opened[1]!.id)
    await loop.stopAll()
    await sessions.disposeAll()
  })
})

describe('labelled accounts of a webhook platform', () => {
  const LINE_ENV = {
    LOOPCLAW_MODEL: 'test-model',
    OPENROUTER_API_KEY: 'k',
    LOOPCLAW_PORT: '0',
    LOOPCLAW_DM_POLICY: 'open',
    LOOPCLAW_OWNERS: 'line:owner',
    LOOPCLAW_LINE_CHANNEL_SECRET: 'line-secret-personal',
    LOOPCLAW_LINE_CHANNEL_ACCESS_TOKEN: 'line-token-personal',
    LOOPCLAW_LINE_CHANNEL_SECRET__MARKETING: 'line-secret-marketing',
    LOOPCLAW_LINE_CHANNEL_ACCESS_TOKEN__MARKETING: 'line-token-marketing',
  }
  const body = (text: string) =>
    JSON.stringify({ events: [{ type: 'message', timestamp: 1, source: { type: 'user', userId: 'U-1' }, message: { id: `m-${text}`, type: 'text', text } }] })
  const post = (path: string, secret: string, text: string) =>
    new Request(`http://localhost${path}`, { method: 'POST', headers: { 'x-line-signature': computeLineSignature(secret, body(text)) }, body: body(text) })

  it('serves each LINE account at /webhooks/line/<account>, verified with its own secret, and answers through it', async () => {
    const adapters = new Map<string, ReturnType<typeof offline<BasePlatformAdapter>>>()
    // The real LINE adapter of each account, built from that account's settings, with no network.
    const builders = (configured: readonly ConfiguredPlatform[]): PlatformBuild[] =>
      adapterBuilders(configured).map((entry) => ({
        ...entry,
        build: () => {
          const adapter = offline(entry.build())
          adapters.set(entry.account === undefined ? entry.platform : `${entry.platform}@${entry.account}`, adapter)
          return adapter
        },
      }))
    const { loop, router, sessions } = composeLoopClaw({
      env: { ...LINE_ENV, LOOPCLAW_WORKSPACE: workspace('MAIN') },
      agentFactory: () => unusedAgent,
      getOrCreate: async () => Object.assign(new FakeAgent({ frames: [assistant('hello back'), finished()] }), { dispose: async () => undefined }),
      builders,
      write: () => undefined,
    })
    await loop.ready
    expect((await router(post('/webhooks/line/marketing', 'line-secret-marketing', 'promo'))).status).toBe(200)
    await waitFor(() => adapters.get('line@marketing')!.sent.length === 1, 2000, 'the marketing reply')
    expect(adapters.get('line')!.sent).toEqual([])
    expect((await router(post('/webhooks/line/marketing', 'line-secret-personal', 'forged'))).status).toBe(401)
    expect((await router(post('/webhooks/line', 'line-secret-personal', 'hi'))).status).toBe(200)
    await waitFor(() => adapters.get('line')!.sent.length === 1, 2000, 'the default reply')
    expect((await router(post('/webhooks/line/sales', 'line-secret-personal', 'nobody'))).status).toBe(404)
    await loop.stopAll()
    await sessions.disposeAll()
  })
})

describe('the webhook path of an account', () => {
  it('reads the account of /webhooks/<platform>/<account>, and answers 404 for an account on a named route', async () => {
    expect(webhookPlatformOf(new URL('http://h/webhooks/line/marketing/'))).toBe('line')
    expect(webhookAccountOf(new URL('http://h/webhooks/line/marketing'))).toBe('marketing')
    expect(webhookAccountOf(new URL('http://h/webhooks/line'))).toBeUndefined()
    const voice: WebhookRoute = { methods: ['POST'], handle: async () => new Response(null, { status: 204 }) }
    const router = createWebhookRouter({ channels: async () => new Response(null, { status: 200 }), write: () => undefined, named: new Map([['voice', voice]]) })
    expect((await router(new Request('http://h/webhooks/voice', { method: 'POST' }))).status).toBe(204)
    expect((await router(new Request('http://h/webhooks/voice/marketing', { method: 'POST' }))).status).toBe(404)
  })
})

describe('labelled synthetic accounts for QA', () => {
  it('drives a labelled synthetic account at /synthetic/accounts/<account>, apart from the default channel', async () => {
    const token = 'control-token-value'
    const channel = openSyntheticChannel()
    const alerts = openSyntheticChannel()
    const handle = qaRoutesFirst(
      { token, channel, accounts: new Map([['alerts', alerts]]), settings: { scenariosFile: undefined, accounts: ['alerts'] }, write: () => undefined },
      undefined,
    )
    const response = await handle(
      new Request('http://loopclaw.test/synthetic/accounts/alerts/inbound', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ chatId: 'chat-a', senderId: 'person-1', text: 'hello' }),
      }),
    )
    expect(response?.status).toBe(202)
    // No runner holds the channel here, so the inbound entry is followed by an `undelivered` one.
    expect(alerts.transcript().filter((entry) => entry.kind === 'inbound').map((entry) => entry.text)).toEqual(['hello'])
    expect(channel.transcript()).toEqual([])
  })
})
