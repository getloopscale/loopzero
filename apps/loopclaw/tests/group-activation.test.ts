import { GatewayRunner } from 'loopzero-gateway'
import type { GatewayHook, MessageEvent, PlatformName } from 'loopzero-gateway'
import { mattermostChannel } from 'loopzero-gateway-mattermost'
import { normalizeSlackEvent, slackChannel } from 'loopzero-gateway-slack'
import { WhatsAppAdapter } from 'loopzero-gateway-whatsapp'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { adapterBuilders } from '../src/channels/adapter-factory.js'
import { createGroupActivationHook } from '../src/channels/group-activation-hook.js'
import type { ConfiguredPlatform } from '../src/channels/platforms.js'
import { FakeAdapter, messageEvent, waitFor } from './fakes.js'

const MENTION_GATED: readonly ConfiguredPlatform[] = [
  { platform: 'slack', settings: { botToken: 'xoxb-placeholder', appToken: 'xapp-placeholder' } },
  { platform: 'mattermost', settings: { baseUrl: 'https://mattermost.example.org', accessToken: 'x' } },
  { platform: 'whatsapp', settings: { accessToken: 'x', phoneNumberId: '1234', appSecret: 'x', verifyToken: 'x' } },
]

const OWNER = 'owner-1'
const BOT = { username: 'loopzero_bot', id: 99 }
const runners: GatewayRunner[] = []

afterEach(async () => {
  vi.clearAllMocks()
  await Promise.all(runners.splice(0).map((runner) => runner.stop()))
})

/** The `requireMention` each of the three descriptors was given; each still builds the real adapter. */
function builtRequireMention(): unknown[] {
  const slack = vi.spyOn(slackChannel, 'create')
  const mattermost = vi.spyOn(mattermostChannel, 'create')
  const from = vi.spyOn(WhatsAppAdapter, 'from')
  for (const { build } of adapterBuilders(MENTION_GATED, {})) build()
  const given = [slack.mock.calls[0]?.[0]?.requireMention, mattermost.mock.calls[0]?.[0]?.requireMention, from.mock.calls[0]?.[1]?.requireMention]
  slack.mockRestore()
  mattermost.mockRestore()
  from.mockRestore()
  return given
}

/** A group message as the Telegram adapter delivers it: the grammy context rides in `telegram.raw`. */
function telegramGroup(text: string, senderId = OWNER, chatId = -100): MessageEvent {
  const event = messageEvent('telegram', text, senderId)
  return {
    ...event,
    channel: { id: String(chatId), type: 'group' },
    telegram: { chatId, messageId: 1, raw: { chat: { id: chatId, type: 'group' }, message: { text }, me: BOT } },
  } as unknown as MessageEvent
}

/** A group message as a mention-aware adapter delivers it: `addressed` says whether it mentions the bot (unset: the adapter could not tell). */
function group(platform: PlatformName, text: string, senderId = OWNER, addressed?: boolean, channelId = 'group-1'): MessageEvent {
  return {
    ...messageEvent(platform, text, senderId),
    channel: { id: channelId, type: 'group' },
    ...(addressed === undefined ? {} : { addressed }),
  } as MessageEvent
}

/** The owner check composition builds from the policy, here for one owner on one platform. */
function ownerOn(platform: PlatformName): (eventPlatform: string, senderId: string) => boolean {
  return (eventPlatform, senderId) => eventPlatform === platform && senderId === OWNER
}

function inflight(runner: GatewayRunner): number {
  return (runner as unknown as { readonly _inflightSize: number })._inflightSize
}

async function app(platform: PlatformName, hook: GatewayHook) {
  const adapter = new FakeAdapter(platform)
  let handled = 0
  const runner = new GatewayRunner({ adapters: [adapter], handler: async () => void (handled += 1), hooks: [hook] })
  runners.push(runner)
  await runner.start()
  return {
    adapter,
    handled: () => handled,
    send: async (event: MessageEvent) => {
      await adapter.deliver(event)
      await waitFor(() => inflight(runner) === 0, 2000, 'the dispatch to settle')
    },
  }
}

describe('group activation', () => {
  it("the shipped slack gateway drops an unmentioned public-channel message and keeps a mentioned one", () => {
    const body = (text: string) =>
      ({ team_id: 'T1', event: { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text, ts: '1.1' } }) as never
    expect(normalizeSlackEvent(body('hello everyone'), 'UBOT', { requireMention: true })).toBeUndefined()
    expect(normalizeSlackEvent(body('<@UBOT> hello'), 'UBOT', { requireMention: true })).toBeDefined()
    expect(normalizeSlackEvent(body('hello everyone'), 'UBOT', { requireMention: false })).toBeDefined()
  })

  it('builds slack, mattermost and whatsapp with their own mention gate off: the hook decides, per group', () => {
    expect(builtRequireMention()).toEqual([false, false, false])
  })

  it.each(['slack', 'mattermost', 'whatsapp', 'discord', 'matrix', 'teams'] as const)(
    'a %s group message reaches the handler under mention only when its adapter marked it addressed',
    async (platform) => {
      const lines: string[] = []
      const chat = await app(platform, createGroupActivationHook({ isOwner: ownerOn(platform), mode: 'mention', write: (line) => void lines.push(line) }))
      await chat.send(group(platform, 'hello everyone', OWNER, false))
      expect(chat.handled()).toBe(0)
      await chat.send(group(platform, 'hello bot', OWNER, true))
      expect(chat.handled()).toBe(1)
      // An adapter that could not tell is read as unmentioned, and says so once.
      await chat.send(group(platform, 'hello?'))
      await chat.send(group(platform, 'hello??'))
      expect(chat.handled()).toBe(1)
      expect(lines).toEqual([`loopclaw-group-activation: a ${platform} group message did not say whether it mentions the bot; treated as unmentioned`])
      // A direct message is never gated.
      await chat.send({ ...messageEvent(platform, 'hi', OWNER), addressed: false } as MessageEvent)
      expect(chat.handled()).toBe(2)
    },
  )

  it('every group message of a mention-aware platform reaches the handler under always', async () => {
    const slack = await app('slack', createGroupActivationHook({ isOwner: ownerOn('slack'), mode: 'always' }))
    await slack.send(group('slack', 'hello everyone', OWNER, false))
    await slack.send(group('slack', 'hello?'))
    expect(slack.handled()).toBe(2)
  })

  it('an owner /activation changes one slack group while the instance runs, and back', async () => {
    const slack = await app('slack', createGroupActivationHook({ isOwner: ownerOn('slack'), mode: 'mention' }))
    await slack.send(group('slack', '/activation always', OWNER, false))
    await slack.send(group('slack', 'hello everyone', OWNER, false))
    expect(slack.handled()).toBe(1)
    // Another group keeps the start-time mode.
    await slack.send(group('slack', 'hello everyone', OWNER, false, 'group-2'))
    expect(slack.handled()).toBe(1)
    await slack.send(group('slack', '/activation mention', OWNER, false))
    await slack.send(group('slack', 'hello everyone', OWNER, false))
    expect(slack.handled()).toBe(1)
    expect(slack.adapter.sent.map((message) => message.text)).toEqual(['Group activation is now always.', 'Group activation is now mention.'])
  })

  it('a mode set in a slack group does not reach a discord group of the same id', async () => {
    const hook = createGroupActivationHook({ isOwner: (_platform, sender) => sender === OWNER, mode: 'mention' })
    const slack = await app('slack', hook)
    const discord = await app('discord', hook)
    await slack.send(group('slack', '/activation always', OWNER, false))
    await discord.send(group('discord', 'hello everyone', OWNER, false))
    expect(discord.handled()).toBe(0)
  })

  it('a telegram group message without a mention never reaches the handler under mention', async () => {
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention' }))
    await telegram.send(telegramGroup('hello everyone'))
    expect(telegram.handled()).toBe(0)
    await telegram.send(telegramGroup('hello @loopzero_bot'))
    expect(telegram.handled()).toBe(1)
  })

  it("an owner /activation always lets the group's unmentioned telegram messages through", async () => {
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention' }))
    await telegram.send(telegramGroup('/activation always'))
    expect(telegram.adapter.sent.map((message) => message.text)).toEqual(['Group activation is now always.'])
    await telegram.send(telegramGroup('hello everyone'))
    expect(telegram.handled()).toBe(1)
    // Another group keeps the start-time mode.
    await telegram.send(telegramGroup('hello everyone', OWNER, -200))
    expect(telegram.handled()).toBe(1)
  })

  it('an owner /activation on a platform whose adapter cannot tell a mention says so and changes nothing', async () => {
    const irc = await app('irc', createGroupActivationHook({ isOwner: ownerOn('irc'), mode: 'mention' }))
    await irc.send(group('irc', '/activation always'))
    expect(irc.adapter.sent.map((message) => message.text)).toEqual([
      'Group activation cannot be changed on irc: its adapter does not say whether a message mentions the bot.',
    ])
    expect(irc.handled()).toBe(0)
    await irc.send(group('irc', 'hello everyone'))
    expect(irc.handled()).toBe(1)
  })

  it('reads an owner /activation that the platform delivers behind a mention of the bot', async () => {
    const slack = await app('slack', createGroupActivationHook({ isOwner: ownerOn('slack'), mode: 'mention' }))
    await slack.send(group('slack', '<@U123BOT> /activation always'))
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention' }))
    await telegram.send(telegramGroup('/activation@loopzero_bot always'))
    expect(slack.adapter.sent.map((message) => message.text)).toEqual(['Group activation is now always.'])
    expect(telegram.adapter.sent.map((message) => message.text)).toEqual(['Group activation is now always.'])
    expect(slack.handled() + telegram.handled()).toBe(0)
  })

  it('answers a malformed owner /activation with its usage and never reaches the handler', async () => {
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention' }))
    await telegram.send(telegramGroup('/activation always now'))
    await telegram.send(telegramGroup('/activation'))
    expect(telegram.adapter.sent.map((message) => message.text)).toEqual([
      'Use /activation mention or /activation always.',
      'Use /activation mention or /activation always.',
    ])
    expect(telegram.handled()).toBe(0)
  })

  it("blocks a paired sender's /activation in silence", async () => {
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention' }))
    await telegram.send(telegramGroup('/activation always', 'paired-friend'))
    await telegram.send(telegramGroup('hello everyone', 'paired-friend'))
    expect(telegram.adapter.sent).toEqual([])
    expect(telegram.handled()).toBe(0)
  })

  it('a telegram group message whose context carries no bot identity is treated as unmentioned and logged once', async () => {
    const lines: string[] = []
    const telegram = await app('telegram', createGroupActivationHook({ isOwner: ownerOn('telegram'), mode: 'mention', write: (line) => void lines.push(line) }))
    const unreadable = (text: string): MessageEvent =>
      ({ ...telegramGroup(text), telegram: { chatId: -100, messageId: 1, raw: { chat: { id: -100, type: 'group' }, message: { text } } } }) as unknown as MessageEvent
    await telegram.send(unreadable('hello @loopzero_bot'))
    await telegram.send(unreadable('hello again @loopzero_bot'))
    expect(telegram.handled()).toBe(0)
    expect(lines).toEqual(['loopclaw-group-activation: a telegram group message carried no bot identity; treated as unmentioned'])
  })

  it('asks the owner check it is given, so a sender that check refuses cannot change a mode', async () => {
    const asked: string[] = []
    const isOwner = (platform: string, senderId: string): boolean => {
      asked.push(`${platform}:${senderId}`)
      return false
    }
    const telegram = await app('telegram', createGroupActivationHook({ isOwner, mode: 'mention' }))
    await telegram.send(telegramGroup('/activation always'))
    expect(asked).toEqual([`telegram:${OWNER}`])
    expect(telegram.adapter.sent).toEqual([])
    await telegram.send(telegramGroup('hello everyone'))
    expect(telegram.handled()).toBe(0)
  })
})
