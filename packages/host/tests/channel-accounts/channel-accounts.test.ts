import { BasePlatformAdapter } from 'loopzero-gateway'
import type {
  ChannelDescriptor,
  GatewayHandler,
  MessageEvent,
  OutboundMessage,
  PlatformName,
  SendResult,
} from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import { startChannels } from '../../src/channel-assistant/channels.js'
import { createChannelAssistant } from '../../src/channel-assistant/index.js'
import {
  ChannelAccountsError,
  DEFAULT_ACCOUNT,
  accountAdapter,
  accountEnv,
  accountOf,
  channelKey,
  createAccountRouter,
  labelledAccounts,
  parseAccountRoute,
} from '../../src/channel-accounts/index.js'
import type { AccountRoute } from '../../src/channel-accounts/index.js'

class FakeAdapter extends BasePlatformAdapter {
  readonly sent: OutboundMessage[] = []
  #handler: ((event: MessageEvent) => Promise<void>) | undefined
  constructor(readonly platform: PlatformName) {
    super()
  }
  async connect(): Promise<boolean> {
    return true
  }
  async disconnect(): Promise<void> {}
  async sendMessage(message: OutboundMessage): Promise<SendResult> {
    this.sent.push(message)
    return { ok: true, messageId: `sent-${String(this.sent.length)}` }
  }
  onInbound(handler: (event: MessageEvent) => Promise<void>): () => void {
    this.#handler = handler
    return () => {
      this.#handler = undefined
    }
  }
  deliver(event: MessageEvent): Promise<'ok' | 'no_handler' | 'handler_threw'> {
    return this.runHandler(this.#handler, event)
  }
}

function telegramEvent(text: string, sender = 'u1'): MessageEvent {
  return {
    id: `m-${text}`,
    platform: 'telegram',
    sender: { id: sender },
    channel: { id: `chat-${sender}`, type: 'dm' },
    text,
    receivedAt: 0,
    telegram: { raw: null },
  } as unknown as MessageEvent
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
  if (!check()) throw new Error('condition not reached in 1 s')
}

describe('labelled account settings', () => {
  const variables = ['APP_TELEGRAM_TOKEN', 'APP_TELEGRAM_PROXY']

  it('finds every labelled account of a platform from <VARIABLE>__<ACCOUNT>, lowercase and sorted', () => {
    const env = {
      APP_TELEGRAM_TOKEN: 't0',
      APP_TELEGRAM_TOKEN__WORK_BOT: 't2',
      APP_TELEGRAM_TOKEN__ALERTS: 't1',
      APP_TELEGRAM_PROXY__ALERTS: 'p1',
      APP_TELEGRAM_TOKEN__BLANK: '  ',
      APP_SLACK_TOKEN__OTHER: 's',
    }
    expect(labelledAccounts(env, variables)).toEqual(['alerts', 'work_bot'])
  })

  it('reads a labelled account from its own variables only, never from the default account', () => {
    const env = {
      APP_TELEGRAM_TOKEN: 't0',
      APP_TELEGRAM_PROXY: 'p0',
      APP_TELEGRAM_TOKEN__ALERTS: 't1',
      APP_STATE_DIR: '/s',
    }
    const view = accountEnv(env, variables, 'alerts')
    expect(view.APP_TELEGRAM_TOKEN).toBe('t1')
    expect(view.APP_TELEGRAM_PROXY).toBeUndefined()
    expect(view.APP_STATE_DIR).toBe('/s')
    expect(accountEnv(env, variables, DEFAULT_ACCOUNT)).toBe(env)
  })

  it('refuses a lowercase or malformed label and the reserved DEFAULT label, naming the variable', () => {
    const refused = (env: Record<string, string>): ChannelAccountsError => {
      try {
        labelledAccounts(env, variables)
      } catch (error) {
        return error as ChannelAccountsError
      }
      throw new Error('not refused')
    }
    expect(refused({ APP_TELEGRAM_TOKEN__alerts: 'x' })).toMatchObject({
      code: 'invalid_account_label',
      subject: 'APP_TELEGRAM_TOKEN__alerts',
    })
    expect(refused({ APP_TELEGRAM_TOKEN__A__B: 'x' }).code).toBe('invalid_account_label')
    expect(refused({ APP_TELEGRAM_TOKEN__DEFAULT: 'secret-value' })).toMatchObject({
      code: 'reserved_account_label',
    })
    expect(refused({ APP_TELEGRAM_TOKEN__DEFAULT: 'secret-value' }).message).not.toContain(
      'secret-value',
    )
  })
})

describe('account routes', () => {
  const agents = ['main', 'home', 'work', 'ops', 'vip', 'team', 'any']

  it('parses platform, account, sender and channel routes, and refuses malformed ones', () => {
    expect(parseAccountRoute('telegram=home')).toEqual({ agent: 'home', platform: 'telegram' })
    expect(parseAccountRoute('telegram@alerts=ops')).toEqual({
      agent: 'ops',
      platform: 'telegram',
      account: 'alerts',
    })
    expect(parseAccountRoute('telegram@*=any')).toEqual({
      agent: 'any',
      platform: 'telegram',
      account: '*',
    })
    expect(parseAccountRoute('slack@work:U1=vip')).toEqual({
      agent: 'vip',
      platform: 'slack',
      account: 'work',
      peer: 'U1',
    })
    expect(parseAccountRoute('matrix:@alice:example.org=vip')).toEqual({
      agent: 'vip',
      platform: 'matrix',
      peer: '@alice:example.org',
    })
    expect(parseAccountRoute('discord@bot2#123=team')).toEqual({
      agent: 'team',
      platform: 'discord',
      account: 'bot2',
      channel: '123',
    })
    for (const bad of [
      'telegram@=x',
      'telegram@Alerts=x',
      '@a=x',
      'telegram#=x',
      'telegram:=x',
      'telegram',
      '=x',
      'telegram=',
    ]) {
      expect(() => parseAccountRoute(bad), bad).toThrow(ChannelAccountsError)
    }
  })

  it('follows OpenClaw precedence: channel, sender, account, every account, then the default agent', () => {
    const routes: AccountRoute[] = [
      { agent: 'any', platform: 'telegram', account: '*' },
      { agent: 'home', platform: 'telegram' },
      { agent: 'ops', platform: 'telegram', account: 'alerts' },
      { agent: 'vip', platform: 'telegram', account: '*', peer: 'boss' },
      { agent: 'team', platform: 'telegram', account: 'alerts', channel: 'G1' },
    ]
    const router = createAccountRouter({ defaultAgent: 'main', agents, routes })
    expect(
      router.match({
        platform: 'telegram',
        account: 'alerts',
        peer: 'boss',
        channel: { id: 'G1', type: 'group' },
      }),
    ).toMatchObject({ agent: 'team', tier: 'channel' })
    expect(router.match({ platform: 'telegram', account: 'alerts', peer: 'boss' })).toMatchObject({
      agent: 'vip',
      tier: 'peer',
    })
    expect(router.match({ platform: 'telegram', account: 'alerts', peer: 'eve' })).toMatchObject({
      agent: 'ops',
      tier: 'account',
    })
    // A route that names no account binds the default account only.
    expect(router.match({ platform: 'telegram', peer: 'eve' })).toMatchObject({
      agent: 'home',
      tier: 'account',
    })
    expect(router.match({ platform: 'telegram', account: 'third', peer: 'eve' })).toMatchObject({
      agent: 'any',
      tier: 'any-account',
    })
    expect(router.match({ platform: 'slack', peer: 'eve' })).toEqual({
      agent: 'main',
      tier: 'default',
    })
    // A channel route never binds a direct message.
    expect(
      router.agentFor({
        platform: 'telegram',
        account: 'alerts',
        peer: 'eve',
        channel: { id: 'G1', type: 'dm' },
      }),
    ).toBe('ops')
  })

  it('prefers an exact account over * inside one tier, then the earlier rule', () => {
    const router = createAccountRouter({
      defaultAgent: 'main',
      agents,
      routes: [
        { agent: 'any', platform: 'telegram', account: '*', peer: 'boss' },
        { agent: 'vip', platform: 'telegram', account: 'alerts', peer: 'boss' },
        { agent: 'home', platform: 'telegram', account: 'alerts', peer: 'boss' },
      ],
    })
    expect(router.agentFor({ platform: 'telegram', account: 'alerts', peer: 'boss' })).toBe('vip')
    expect(router.agentFor({ platform: 'telegram', peer: 'boss' })).toBe('any')
  })

  it('refuses a route to an unconfigured agent or one that binds both a sender and a channel', () => {
    expect(() =>
      createAccountRouter({
        defaultAgent: 'main',
        agents,
        routes: [{ agent: 'ghost', platform: 'x' }],
      }),
    ).toThrow(/unconfigured agent: ghost/)
    expect(() =>
      createAccountRouter({
        defaultAgent: 'main',
        agents,
        routes: [{ agent: 'vip', platform: 'x', peer: 'a', channel: 'b' }],
      }),
    ).toThrow(ChannelAccountsError)
  })
})

describe('account channels', () => {
  it('stamps the receiving account on an inbound event and keeps the adapter for everything else', async () => {
    const raw = new FakeAdapter('telegram')
    const seen: MessageEvent[] = []
    const wrapped = accountAdapter(raw, 'alerts')
    wrapped.onInbound(async (event) => {
      seen.push(event)
    })
    await raw.deliver(telegramEvent('hi'))
    expect(accountOf(seen[0]!)).toBe('alerts')
    expect(wrapped.platform).toBe('telegram')
    await wrapped.sendMessage({ channel: { id: 'c', type: 'dm' }, text: 'out' })
    expect(raw.sent.map((message) => message.text)).toEqual(['out'])
    expect(accountAdapter(raw, DEFAULT_ACCOUNT)).toBe(raw)
    expect(accountOf(telegramEvent('x'))).toBe('default')
  })

  it('runs two accounts of one platform: each event carries its account and is answered through the adapter that received it', async () => {
    const personal = new FakeAdapter('telegram')
    const alerts = new FakeAdapter('telegram')
    const lines: string[] = []
    const handler: GatewayHandler = async (event, ctx) => {
      await ctx.reply(`answered by ${accountOf(event)}`)
    }
    const set = startChannels({
      channels: [
        { platform: 'telegram', build: () => personal },
        { platform: 'telegram', account: 'alerts', build: () => alerts },
      ],
      handler,
      hooks: [],
      secrets: [],
      write: (line) => lines.push(line),
      startTimeoutMs: 5000,
      onBuilt: () => undefined,
    })
    await set.ready
    expect([...set.startedAccounts.keys()].sort((a, b) => a.localeCompare(b))).toEqual([
      'telegram',
      channelKey('telegram', 'alerts'),
    ])
    expect(set.started.get('telegram')?.adapter).toBe(personal)
    expect(lines).toEqual(
      expect.arrayContaining(['telegram: connected', 'telegram@alerts: connected']),
    )
    await alerts.deliver(telegramEvent('one'))
    await personal.deliver(telegramEvent('two'))
    await until(() => alerts.sent.length === 1 && personal.sent.length === 1)
    expect(alerts.sent[0]!.text).toBe('answered by alerts')
    expect(personal.sent[0]!.text).toBe('answered by default')
    await set.stop()
    expect(set.startedAccounts.size).toBe(0)
  })

  it('refuses one account given twice', () => {
    const base = {
      handler: async () => undefined,
      hooks: [],
      secrets: [],
      write: () => undefined,
      startTimeoutMs: 100,
      onBuilt: () => undefined,
    }
    expect(() =>
      startChannels({
        ...base,
        channels: [
          { platform: 'telegram', account: 'a', build: () => new FakeAdapter('telegram') },
          { platform: 'telegram', account: 'a', build: () => new FakeAdapter('telegram') },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: 'duplicate_account' }))
  })
})

/** A webhook platform whose requests are signed with the receiving account's own secret. */
class SignedAdapter extends FakeAdapter {
  constructor(readonly secret: string) {
    super('line')
  }
}

const signedChannel: ChannelDescriptor<SignedAdapter> = {
  platform: 'line',
  transport: 'webhook',
  config: [],
  create: () => new SignedAdapter('unused'),
  webhook: {
    verify: (adapter, request) => request.headers['x-secret'] === adapter.secret,
    ingest: async (adapter, payload) => {
      const text = (payload as { text: string }).text
      await adapter.deliver({ ...telegramEvent(text), platform: 'line' } as MessageEvent)
      return 'delivered'
    },
  },
}

describe('webhook accounts', () => {
  it('serves each account of a webhook platform at its own path, verified with that account secret', async () => {
    const personal = new SignedAdapter('personal-secret-1')
    const marketing = new SignedAdapter('marketing-secret-2')
    const answered: string[] = []
    const assistant = createChannelAssistant({
      channels: [
        { platform: 'line', descriptor: signedChannel, build: () => personal },
        {
          platform: 'line',
          account: 'marketing',
          descriptor: signedChannel,
          build: () => marketing,
        },
      ],
      sessions: { agent: () => ({}) as never },
      replyHandler: () => async (event) => {
        answered.push(`${accountOf(event)}:${event.text}`)
      },
      accessHook: { name: 'open', pre_inbound: () => undefined },
      platformFor: (url) => url.pathname.split('/')[2] as PlatformName,
      accountFor: (url) => url.pathname.split('/')[3],
    })
    await assistant.start()
    const post = (path: string, secret: string, text: string) =>
      assistant.router(
        new Request(`http://localhost${path}`, {
          method: 'POST',
          headers: { 'x-secret': secret },
          body: JSON.stringify({ text }),
        }),
      )
    expect((await post('/webhooks/line/marketing', 'marketing-secret-2', 'promo')).status).toBe(200)
    expect((await post('/webhooks/line', 'personal-secret-1', 'hello')).status).toBe(200)
    expect((await post('/webhooks/line/marketing', 'personal-secret-1', 'forged')).status).toBe(401)
    expect((await post('/webhooks/line/sales', 'personal-secret-1', 'nobody')).status).toBe(404)
    await until(() => answered.length === 2)
    expect([...answered].sort((a, b) => a.localeCompare(b))).toEqual([
      'default:hello',
      'marketing:promo',
    ])
    await assistant.close()
  })
})
