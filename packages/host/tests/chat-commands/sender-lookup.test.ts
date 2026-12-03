import type { MessageEvent } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  createSenderNames,
  platformUserLookupOf,
  resolveSenderNames,
} from '../../src/chat-commands/index.js'

/** A Slack adapter as `getApp()` exposes Bolt's Web API client: `users.info`, with the payload Slack documents. */
const slackAdapter = (
  users: Record<
    string,
    { name: string; real_name?: string; profile?: { display_name?: string; real_name?: string } }
  >,
) => {
  const asked: string[] = []
  return {
    platform: 'slack',
    asked,
    getApp: () => ({
      client: {
        users: {
          info: (args: { user: string }) => {
            asked.push(args.user)
            const user = users[args.user]
            if (user === undefined)
              return Promise.reject(
                Object.assign(new Error('An API error occurred: user_not_found'), {
                  data: { ok: false, error: 'user_not_found' },
                }),
              )
            return Promise.resolve({ ok: true, user: { id: args.user, ...user } })
          },
        },
      },
    }),
  }
}

/** A Discord adapter as `getBot()` exposes the discord.js client: `users.fetch` resolves a `User`. */
const discordAdapter = {
  platform: 'discord',
  getBot: () => ({
    users: {
      fetch: (id: string) =>
        Promise.resolve({
          id,
          username: 'grace_h',
          globalName: id === '1' ? 'Grace Hopper' : null,
        }),
    },
  }),
}

/** A Telegram adapter as `getBot()` exposes grammY: `api.getChat` answers a private chat's names. */
const telegramAdapter = {
  platform: 'telegram',
  getBot: () => ({
    api: {
      getChat: (id: number | string) =>
        Promise.resolve(
          String(id) === '7'
            ? { id: 7, type: 'private', first_name: 'Ada', last_name: 'Lovelace' }
            : { id: 8, type: 'private', first_name: '', username: 'turing' },
        ),
    },
  }),
}

describe('platformUserLookupOf', () => {
  it('asks Slack users.info and names the sender by display name, then real name, then handle, as OpenClaw does', async () => {
    const adapter = slackAdapter({
      U1: { name: 'ada', real_name: 'Ada Lovelace', profile: { display_name: 'Ada' } },
      U2: { name: 'grace', real_name: 'Grace Hopper', profile: { display_name: '' } },
      U3: { name: 'alan' },
    })
    const lookup = platformUserLookupOf('slack', adapter)!

    expect(await lookup('U1')).toBe('Ada')
    expect(await lookup('U2')).toBe('Grace Hopper')
    expect(await lookup('U3')).toBe('alan')
    expect(await lookup('U404')).toBeUndefined()
    expect(adapter.asked).toEqual(['U1', 'U2', 'U3', 'U404'])
  })

  it('asks Discord for the user and Telegram for the private chat', async () => {
    expect(await platformUserLookupOf('discord', discordAdapter)!('1')).toBe('Grace Hopper')
    expect(await platformUserLookupOf('discord', discordAdapter)!('2')).toBe('grace_h')
    expect(await platformUserLookupOf('telegram', telegramAdapter)!('7')).toBe('Ada Lovelace')
    expect(await platformUserLookupOf('telegram', telegramAdapter)!('8')).toBe('@turing')
  })

  it('offers no lookup for a platform whose adapter exposes none, or a Slack adapter not connected yet', () => {
    expect(platformUserLookupOf('irc', { platform: 'irc' })).toBeUndefined()
    expect(platformUserLookupOf('slack', { getApp: () => undefined })).toBeUndefined()
    expect(platformUserLookupOf('telegram', undefined)).toBeUndefined()
  })
})

describe('resolveSenderNames', () => {
  const seen = createSenderNames()
  seen.record({
    platform: 'irc',
    sender: { id: 'nick', displayName: 'Nick Seen' },
  } as unknown as MessageEvent)

  it('says the names came from the platform when it has a lookup', async () => {
    const resolved = await resolveSenderNames({
      platform: 'slack',
      senderIds: ['U1', 'U404'],
      lookup: platformUserLookupOf(
        'slack',
        slackAdapter({ U1: { name: 'ada', profile: { display_name: 'Ada' } } }),
      ),
      seen,
    })

    expect(resolved).toEqual({ source: 'platform', names: new Map([['U1', 'Ada']]), failed: 0 })
  })

  it('falls back to the names seen since the start where the platform has no lookup', async () => {
    const resolved = await resolveSenderNames({
      platform: 'irc',
      senderIds: ['nick', 'other'],
      seen,
    })

    expect(resolved).toEqual({ source: 'seen', names: new Map([['nick', 'Nick Seen']]), failed: 0 })
  })

  it('counts a lookup that failed and shows the seen name for it, never a failure as a name', async () => {
    const failing = (): Promise<string | undefined> => Promise.reject(new Error('ratelimited'))
    const names = createSenderNames()
    names.record({
      platform: 'slack',
      sender: { id: 'U9', displayName: 'Seen Name' },
    } as unknown as MessageEvent)

    const resolved = await resolveSenderNames({
      platform: 'slack',
      senderIds: ['U9'],
      lookup: failing,
      seen: names,
    })

    expect(resolved).toEqual({
      source: 'platform',
      names: new Map([['U9', 'Seen Name']]),
      failed: 1,
    })
  })
})
