import { describe, expect, it } from 'vitest'

import {
  ALLOWLIST_USAGE,
  allowlistAccountOf,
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
    expect(parseAllowlistCommand('')).toEqual({ action: 'list', scope: 'dm', resolve: false })
    expect(parseAllowlistCommand('  list ')).toEqual({
      action: 'list',
      scope: 'dm',
      resolve: false,
    })
  })

  it('reads a listing of one scope or both, for a named channel', () => {
    expect(parseAllowlistCommand('list group')).toEqual({
      action: 'list',
      scope: 'group',
      resolve: false,
    })
    expect(parseAllowlistCommand('all --channel Discord')).toEqual({
      action: 'list',
      scope: 'all',
      channel: 'discord',
      resolve: false,
    })
    expect(parseAllowlistCommand('list scope=all channel=slack')).toEqual({
      action: 'list',
      scope: 'all',
      channel: 'slack',
      resolve: false,
    })
  })

  it('reads an add in the direct-message scope when none is named, the sender as given', () => {
    expect(parseAllowlistCommand('add 123456')).toEqual({
      action: 'add',
      scope: 'dm',
      target: 'both',
      entry: '123456',
    })
  })

  it('reads an add or a remove with its scope and channel in any order around the entry', () => {
    expect(parseAllowlistCommand('ADD group 42 --channel telegram')).toEqual({
      action: 'add',
      scope: 'group',
      channel: 'telegram',
      target: 'both',
      entry: '42',
    })
    expect(parseAllowlistCommand('remove channel=matrix @me:example.org scope=group')).toEqual({
      action: 'remove',
      scope: 'group',
      channel: 'matrix',
      target: 'both',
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

  it('reads --account and account= on a listing and on a change, lower case', () => {
    expect(parseAllowlistCommand('list --account Alerts --channel telegram')).toEqual({
      action: 'list',
      scope: 'dm',
      channel: 'telegram',
      account: 'alerts',
      resolve: false,
    })
    expect(parseAllowlistCommand('add group 42 account=work_bot')).toEqual({
      action: 'add',
      scope: 'group',
      account: 'work_bot',
      target: 'both',
      entry: '42',
    })
  })

  it('reads --resolve on a listing', () => {
    expect(parseAllowlistCommand('all --resolve')).toEqual({
      action: 'list',
      scope: 'all',
      resolve: true,
    })
  })

  it('reads --config and --store as the target of a change', () => {
    expect(parseAllowlistCommand('add 42 --config')).toMatchObject({ target: 'config' })
    expect(parseAllowlistCommand('remove --store 42')).toMatchObject({ target: 'store' })
  })

  it('refuses --config and --store together', () => {
    expect(refusalOf(() => parseAllowlistCommand('add 42 --config --store'))).toMatchObject({
      code: 'target_conflict',
    })
  })

  it('refuses --store on the group scope, since a pairing admits direct messages only', () => {
    expect(refusalOf(() => parseAllowlistCommand('add group 42 --store'))).toMatchObject({
      code: 'store_dm_only',
    })
  })

  it('refuses an --account that is no account id', () => {
    expect(refusalOf(() => parseAllowlistCommand('add 42 --account __bad'))).toMatchObject({
      code: 'invalid_account',
    })
  })

  it.each([
    ['add 42 --resolve', '--resolve'],
    ['list --config', '--config'],
    ['list --store', '--store'],
    ['add 42 --force', '--force'],
    ['add 42 mode=fast', 'mode='],
  ])('refuses %s, naming the option it does not take there', (arg, option) => {
    const refusal = refusalOf(() => parseAllowlistCommand(arg))

    expect(refusal).toBeInstanceOf(AllowlistCommandError)
    expect(refusal).toMatchObject({ code: 'unknown_option' })
    expect((refusal as Error).message).toContain(option)
  })
})

describe('allowlistAccountOf', () => {
  const origin = { channel: 'telegram', account: 'alerts' }

  it('takes the account --account names', () => {
    expect(allowlistAccountOf({ account: 'work' }, { channel: 'telegram' }, origin)).toBe('work')
  })

  it('takes the account the command came in on when it acts on the same channel', () => {
    expect(allowlistAccountOf({}, { channel: 'telegram' }, origin)).toBe('alerts')
  })

  it('takes the default account for another channel', () => {
    expect(allowlistAccountOf({}, { channel: 'slack' }, origin)).toBe('default')
  })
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
