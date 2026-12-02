import { describe, expect, it } from 'vitest'

import {
  ALLOWLIST_USAGE,
  AllowlistCommandError,
  allowlistSenderOf,
  parseAllowlistCommand,
} from '../../src/chat-commands/index.js'

const refusalOf = (run: () => unknown): unknown => {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('expected a refusal')
}

describe('parseAllowlistCommand', () => {
  it('reads a bare command as a listing of the direct-message scope', () => {
    expect(parseAllowlistCommand('')).toEqual({ action: 'list', scope: 'dm' })
    expect(parseAllowlistCommand('  list ')).toEqual({ action: 'list', scope: 'dm' })
  })

  it('reads a listing of one scope or both, for a named channel', () => {
    expect(parseAllowlistCommand('list group')).toEqual({ action: 'list', scope: 'group' })
    expect(parseAllowlistCommand('all --channel Discord')).toEqual({
      action: 'list',
      scope: 'all',
      channel: 'discord',
    })
    expect(parseAllowlistCommand('list scope=all channel=slack')).toEqual({
      action: 'list',
      scope: 'all',
      channel: 'slack',
    })
  })

  it('reads an add in the direct-message scope when none is named, the sender as given', () => {
    expect(parseAllowlistCommand('add 123456')).toEqual({
      action: 'add',
      scope: 'dm',
      entry: '123456',
    })
  })

  it('reads an add or a remove with its scope and channel in any order around the entry', () => {
    expect(parseAllowlistCommand('ADD group 42 --channel telegram')).toEqual({
      action: 'add',
      scope: 'group',
      channel: 'telegram',
      entry: '42',
    })
    expect(parseAllowlistCommand('remove channel=matrix @me:example.org scope=group')).toEqual({
      action: 'remove',
      scope: 'group',
      channel: 'matrix',
      entry: '@me:example.org',
    })
  })

  it.each([
    ['an add with no entry', 'add dm'],
    ['a remove with no entry', 'remove --channel telegram'],
    ['a channel flag with no value', 'add 42 --channel'],
    ['a word that is no action', 'telegram:42'],
    ['a listing with an entry', 'list dm 42'],
  ])('refuses %s with the usage', (_case, arg) => {
    const refusal = refusalOf(() => parseAllowlistCommand(arg))

    expect(refusal).toBeInstanceOf(AllowlistCommandError)
    expect(refusal).toMatchObject({ code: 'usage', message: ALLOWLIST_USAGE })
  })

  it('refuses a change in both scopes at once, which must name dm or group', () => {
    expect(refusalOf(() => parseAllowlistCommand('add all 42'))).toMatchObject({
      code: 'scope_required',
    })
  })

  it.each(['--account', '--resolve', '--store', '--config', 'account=work'])(
    'refuses the option %s, which it does not support, naming it',
    (option) => {
      const refusal = refusalOf(() => parseAllowlistCommand(`add 42 ${option}`))

      expect(refusal).toBeInstanceOf(AllowlistCommandError)
      expect(refusal).toMatchObject({ code: 'unknown_option' })
      expect((refusal as Error).message).toContain(option.split('=')[0])
    },
  )
})

describe('allowlistSenderOf', () => {
  const CHANNELS = ['telegram', 'matrix', 'sms']

  it('takes the channel the command was sent in when the entry names none', () => {
    expect(
      allowlistSenderOf({ entry: '123456' }, { currentChannel: 'telegram', channels: CHANNELS }),
    ).toEqual({ channel: 'telegram', senderId: '123456' })
  })

  it('takes the channel the command names over the current one', () => {
    expect(
      allowlistSenderOf(
        { entry: '@me:example.org', channel: 'matrix' },
        { currentChannel: 'telegram', channels: CHANNELS },
      ),
    ).toEqual({ channel: 'matrix', senderId: '@me:example.org' })
  })

  it('reads a channel prefix on the entry, and keeps the colons of an id that has its own', () => {
    expect(
      allowlistSenderOf(
        { entry: 'matrix:@me:example.org' },
        { currentChannel: 'telegram', channels: CHANNELS },
      ),
    ).toEqual({ channel: 'matrix', senderId: '@me:example.org' })
    expect(
      allowlistSenderOf(
        { entry: '@me:example.org' },
        { currentChannel: 'matrix', channels: CHANNELS },
      ),
    ).toEqual({ channel: 'matrix', senderId: '@me:example.org' })
  })

  it('refuses a channel it does not know, and an entry whose prefix contradicts the named channel', () => {
    expect(
      refusalOf(() =>
        allowlistSenderOf(
          { entry: '42', channel: 'fax' },
          { currentChannel: 'telegram', channels: CHANNELS },
        ),
      ),
    ).toMatchObject({ code: 'unknown_channel' })
    expect(
      refusalOf(() =>
        allowlistSenderOf(
          { entry: 'telegram:42', channel: 'matrix' },
          { currentChannel: 'telegram', channels: CHANNELS },
        ),
      ),
    ).toMatchObject({ code: 'channel_mismatch' })
  })

  it('refuses an entry that is only a channel prefix', () => {
    expect(
      refusalOf(() =>
        allowlistSenderOf(
          { entry: 'telegram:' },
          { currentChannel: 'telegram', channels: CHANNELS },
        ),
      ),
    ).toMatchObject({ code: 'usage' })
  })
})
