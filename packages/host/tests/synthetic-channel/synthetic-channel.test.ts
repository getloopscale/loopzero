import { createChannels, GatewayRunner } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createSyntheticChannel,
  SYNTHETIC_PLATFORM,
  SyntheticChannelError,
  syntheticChannelRoutes,
  type SyntheticChannel,
} from '../../src/synthetic-channel/index.js'

const TOKEN = 'synthetic-test-token-0123456789'
const runners: GatewayRunner[] = []

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.stop()
})

/** A runner over the synthetic adapter whose handler echoes, then edits, reacts and types. */
async function echoBot(channel: SyntheticChannel): Promise<GatewayRunner> {
  const runner = new GatewayRunner({
    adapters: [channel.adapter],
    handler: async (event, ctx) => {
      await channel.adapter.react(event.channel.id, event.id, '👀')
      const sent = await ctx.reply(`echo: ${event.text}`)
      if (event.text.includes('edit') && sent.messageId !== undefined)
        await channel.adapter.editMessage(sent.messageId, {
          channel: event.channel,
          text: `edited: ${event.text}`,
        })
    },
  })
  runners.push(runner)
  await runner.start()
  return runner
}

describe('createSyntheticChannel', () => {
  it('drives a gateway runner end to end: inject as a sender, read what the bot sent, edited, reacted and typed', async () => {
    const channel = createSyntheticChannel()
    await echoBot(channel)
    const injected = channel.inject({
      chatId: 'room-1',
      chatType: 'group',
      senderId: 'alice',
      senderName: 'Alice',
      text: 'please edit',
    })
    expect(await injected.delivered).toBe('ok')
    // The runner may still be in its turn when the handler call returns: wait for the edit.
    await channel.next({
      after: injected.seq,
      chatId: 'room-1',
      kinds: ['edited'],
      timeoutMs: 5_000,
    })
    const entries = channel.transcript({ chatId: 'room-1' })
    // The runner shows typing on its own schedule, so only the order of the rest is fixed.
    expect(entries.filter((entry) => entry.kind !== 'typing').map((entry) => entry.kind)).toEqual([
      'inbound',
      'reaction',
      'sent',
      'edited',
    ])
    expect(entries.some((entry) => entry.kind === 'typing')).toBe(true)
    const byKind = (kind: string) => entries.find((entry) => entry.kind === kind)!
    expect(byKind('inbound')).toMatchObject({
      senderId: 'alice',
      senderName: 'Alice',
      chatType: 'group',
      text: 'please edit',
    })
    expect(byKind('reaction')).toMatchObject({ emoji: '👀', messageId: injected.messageId })
    expect(byKind('sent')).toMatchObject({ senderId: 'bot', text: 'echo: please edit' })
    expect(byKind('edited')).toMatchObject({
      messageId: byKind('sent').messageId,
      text: 'edited: please edit',
    })
    expect(channel.botMessages('room-1')).toEqual([
      { messageId: byKind('sent').messageId, text: 'edited: please edit' },
    ])
    expect(channel.adapter.platform).toBe(SYNTHETIC_PLATFORM)
    expect(channel.adapter.capabilities).toMatchObject({
      edit: true,
      reactions: true,
      typing: true,
      attachments: ['image', 'audio'],
    })
  })

  it('waits with next until the bot answers, and gives up empty at the deadline', async () => {
    const channel = createSyntheticChannel()
    const silent = await channel.next({ after: 0, chatId: 'nobody', timeoutMs: 20 })
    expect(silent).toEqual([])
    await echoBot(channel)
    const { seq } = channel.inject({ chatId: 'dm-1', senderId: 'bob', text: 'ping' })
    const [reply] = await channel.next({
      after: seq,
      chatId: 'dm-1',
      kinds: ['sent'],
      timeoutMs: 5_000,
    })
    expect(reply).toMatchObject({ kind: 'sent', text: 'echo: ping', chatType: 'dm' })
  })

  it('records an undelivered entry when no handler is subscribed or the handler throws', async () => {
    const channel = createSyntheticChannel()
    expect(await channel.inject({ chatId: 'c', senderId: 's', text: 'hello' }).delivered).toBe(
      'no_handler',
    )
    channel.adapter.onInbound(() => Promise.reject(new Error('handler bug')))
    expect(await channel.inject({ chatId: 'c', senderId: 's', text: 'again' }).delivered).toBe(
      'handler_threw',
    )
    expect(
      channel
        .transcript({ chatId: 'c' })
        .filter((entry) => entry.kind === 'undelivered')
        .map((entry) => entry.reason),
    ).toEqual(['no_handler', 'handler_threw'])
  })

  it('keeps the adapter contract: empty text, not connected, unknown edit id, and attachments recorded without bytes', async () => {
    const { adapter } = createSyntheticChannel()
    const channel = { id: 'c-1', type: 'dm' as const }
    expect((await adapter.sendMessage({ channel, text: 'x' })).error?.code).toBe('not_connected')
    expect(await adapter.connect()).toBe(true)
    expect(await adapter.connect()).toBe(true)
    expect((await adapter.sendMessage({ channel, text: '  ' })).error?.code).toBe('empty_text')
    expect((await adapter.editMessage('bot-99', { channel, text: 'x' })).error?.code).toBe(
      'invalid_message_id',
    )
    const sent = await adapter.sendMessage({
      channel,
      text: '',
      attachments: [
        {
          kind: 'image',
          mediaType: 'image/png',
          data: new Uint8Array([1, 2, 3]),
          filename: 'a.png',
        },
      ],
    })
    expect(sent.ok).toBe(true)
    await adapter.disconnect()
    await adapter.disconnect()
  })

  it('records a streamed file attachment with its declared size, never reading the stream', async () => {
    const channel = createSyntheticChannel()
    await channel.adapter.connect()
    const stream = (): ReadableStream<Uint8Array> => {
      throw new Error('the summary must not read the stream')
    }
    const sent = await channel.adapter.sendMessage({
      channel: { id: 'c-2', type: 'dm' },
      text: 'here is the clip',
      attachments: [
        {
          kind: 'file',
          filename: 'clip.mp4',
          mediaType: 'video/mp4',
          data: { size: 4096, stream },
        },
      ],
    })
    expect(sent.ok).toBe(true)
    const [entry] = channel.transcript({ chatId: 'c-2' })
    expect(entry).toMatchObject({
      kind: 'sent',
      attachments: [{ kind: 'file', mediaType: 'video/mp4', bytes: 4096, filename: 'clip.mp4' }],
    })
    await channel.adapter.disconnect()
  })

  it('refuses an inbound message a platform could not produce, naming the field', () => {
    const channel = createSyntheticChannel()
    expect(() => channel.inject({ chatId: '../x', senderId: 'a', text: 'hi' })).toThrow(
      /chatId must be/,
    )
    expect(() => channel.inject({ chatId: 'c', senderId: 'a', text: '   ' })).toThrow(
      SyntheticChannelError,
    )
    expect(() =>
      channel.inject({ chatId: 'c', senderId: 'a', text: 'x', chatType: 'channel' as never }),
    ).toThrow(/chatType/)
  })

  it('builds through createChannels from its descriptor, with an authenticated sender identity', () => {
    const channel = createSyntheticChannel()
    const { adapters, rejected } = createChannels([{ descriptor: channel.descriptor }])
    expect(rejected).toEqual([])
    expect(adapters[0]).toBe(channel.adapter)
    expect(channel.descriptor.senderIdentity).toBe('authenticated')
  })

  it('keeps at most maxEntries, dropping the oldest, while seq keeps growing', () => {
    const channel = createSyntheticChannel({ maxEntries: 2 })
    for (const text of ['a', 'b', 'c']) channel.inject({ chatId: 'c', senderId: 's', text })
    expect(channel.transcript().map((entry) => entry.text)).toEqual(['b', 'c'])
    channel.clear()
    expect(channel.transcript()).toEqual([])
    expect(channel.lastSeq()).toBeGreaterThanOrEqual(3)
  })
})

describe('syntheticChannelRoutes', () => {
  const request = (path: string, init: RequestInit & { token?: string | null } = {}): Request => {
    const { token = TOKEN, ...rest } = init
    const headers = new Headers(rest.headers)
    headers.set('content-type', 'application/json')
    if (token !== null) headers.set('authorization', `Bearer ${token}`)
    return new Request(`http://synthetic.test${path}`, { ...rest, headers })
  }
  const routesOf = (channel: SyntheticChannel) =>
    syntheticChannelRoutes(channel, {
      authorize: (req) => req.headers.get('authorization') === `Bearer ${TOKEN}`,
      maxBodyBytes: 512,
    })

  it('injects over HTTP and long-polls the reply, behind the credential', async () => {
    const channel = createSyntheticChannel()
    await echoBot(channel)
    const routes = routesOf(channel)
    expect(await routes(request('/elsewhere'))).toBeUndefined()
    expect((await routes(request('/synthetic/transcript', { token: null })))?.status).toBe(401)
    expect(
      (await routes(request('/synthetic/transcript', { token: 'wrong-token-wrong-token' })))
        ?.status,
    ).toBe(401)
    const posted = await routes(
      request('/synthetic/inbound', {
        method: 'POST',
        body: JSON.stringify({ chatId: 'h1', senderId: 'carol', text: 'hi' }),
      }),
    )
    expect(posted?.status).toBe(202)
    const { seq } = (await posted!.json()) as { seq: number }
    const next = await routes(
      request(`/synthetic/next?after=${seq}&chatId=h1&kinds=sent&timeoutMs=5000`),
    )
    const page = (await next!.json()) as { entries: { text: string }[]; last: number }
    expect(page.entries.map((entry) => entry.text)).toEqual(['echo: hi'])
    expect(page.last).toBeGreaterThan(seq)
    const all = (await (await routes(request('/synthetic/transcript?chatId=h1')))!.json()) as {
      entries: unknown[]
    }
    expect(all.entries.length).toBeGreaterThanOrEqual(2)
    expect((await routes(request('/synthetic/clear', { method: 'POST' })))?.status).toBe(204)
    expect(channel.transcript()).toEqual([])
  })

  it('answers typed refusals: 400 for a bad message or query, 405 for a wrong verb, 413 over the limit', async () => {
    const routes = routesOf(createSyntheticChannel())
    const bad = await routes(
      request('/synthetic/inbound', {
        method: 'POST',
        body: JSON.stringify({ chatId: 'c', senderId: 's' }),
      }),
    )
    expect(bad?.status).toBe(400)
    expect(await bad!.json()).toMatchObject({
      error: 'invalid_request',
      message: expect.stringMatching(/text/),
    })
    expect(
      (await routes(request('/synthetic/inbound', { method: 'POST', body: '{nope' })))?.status,
    ).toBe(400)
    expect((await routes(request('/synthetic/inbound')))?.status).toBe(405)
    expect((await routes(request('/synthetic/next?kinds=sent,bogus')))?.status).toBe(400)
    expect((await routes(request('/synthetic/next?after=-1')))?.status).toBe(400)
    expect(
      (
        await routes(
          request('/synthetic/inbound', {
            method: 'POST',
            body: JSON.stringify({ text: 'x'.repeat(600) }),
          }),
        )
      )?.status,
    ).toBe(413)
    expect((await routes(request('/synthetic/unknown')))?.status).toBe(404)
  })
})
