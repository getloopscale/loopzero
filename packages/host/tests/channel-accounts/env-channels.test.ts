import type { ChannelConfigField, ChannelDescriptor, PlatformName } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  ChannelAccountsError,
  envChannelVariables,
  requiredEnvChannelVariables,
  resolveEnvChannels,
} from '../../src/channel-accounts/index.js'
import type { EnvChannelSpec } from '../../src/channel-accounts/index.js'

/** A field as the published `ChannelConfigField` declares it. */
function field(key: string, env: string, required: boolean, secret = true): ChannelConfigField {
  return { key, env, required, secret, description: key }
}

/** A socket descriptor shaped like the published `ChannelDescriptor`; nothing here builds an adapter. */
function descriptor(
  platform: PlatformName,
  config: readonly ChannelConfigField[],
): ChannelDescriptor {
  return {
    platform,
    transport: 'socket',
    config,
    senderIdentity: 'authenticated',
    create: () => {
      throw new Error('not built in these tests')
    },
  }
}

const telegram: EnvChannelSpec = {
  descriptor: descriptor('telegram', [field('token', 'TELEGRAM_TOKEN', true)]),
  keys: ['token'],
}
const slack: EnvChannelSpec = {
  descriptor: descriptor('slack', [
    field('botToken', 'SLACK_BOT_TOKEN', true),
    field('appToken', 'SLACK_APP_TOKEN', true),
  ]),
  keys: ['botToken', 'appToken'],
}

/** The `ChannelAccountsError` `run` throws, so a test asserts its code, message and subject. */
function refusal(run: () => unknown): ChannelAccountsError {
  try {
    run()
  } catch (error) {
    if (error instanceof ChannelAccountsError) return error
    throw error
  }
  throw new Error('expected a ChannelAccountsError')
}

describe('resolveEnvChannels', () => {
  it('reads the default account behind the prefix, trimmed, and masks every required value', () => {
    const resolved = resolveEnvChannels(
      { telegram },
      { APP_TELEGRAM_TOKEN: ' tok \n' },
      { prefix: 'APP_' },
    )
    expect(resolved).toEqual({
      configured: [{ platform: 'telegram', settings: { token: 'tok' } }],
      skipped: [],
      secrets: ['tok'],
    })
  })

  it('skips a platform whose required variables are blank, listing them in keys order', () => {
    const resolved = resolveEnvChannels(
      { slack },
      { APP_SLACK_APP_TOKEN: '  ' },
      { prefix: 'APP_' },
    )
    expect(resolved.configured).toEqual([])
    expect(resolved.skipped).toEqual([
      { platform: 'slack', missing: ['APP_SLACK_BOT_TOKEN', 'APP_SLACK_APP_TOKEN'] },
    ])
  })

  it('adds one account per labelled set after the default one, read from its own variables only', () => {
    const resolved = resolveEnvChannels(
      { slack },
      {
        APP_SLACK_BOT_TOKEN__WORK: 'xoxb',
        APP_SLACK_APP_TOKEN__WORK: 'xapp',
        APP_SLACK_APP_TOKEN: 'shared',
      },
      { prefix: 'APP_' },
    )
    expect(resolved.configured).toEqual([
      { platform: 'slack', account: 'work', settings: { botToken: 'xoxb', appToken: 'xapp' } },
    ])
    expect(resolved.skipped).toEqual([{ platform: 'slack', missing: ['APP_SLACK_BOT_TOKEN'] }])
    expect(resolved.secrets).toEqual(['xoxb', 'xapp'])
  })

  it('refuses a labelled set that lacks a variable, naming the labelled variable and no value', () => {
    const error = refusal(() =>
      resolveEnvChannels(
        { slack },
        { APP_SLACK_BOT_TOKEN__WORK: 'xoxb-secret' },
        { prefix: 'APP_' },
      ),
    )
    expect(error.code).toBe('incomplete_account')
    expect(error.message).toBe('slack@work is missing APP_SLACK_APP_TOKEN__WORK')
    expect(error.subject).toBe('APP_SLACK_APP_TOKEN__WORK')
  })

  it('refuses a labelled set of a single-account platform under its label', () => {
    const error = refusal(() =>
      resolveEnvChannels(
        { email: { ...telegram, singleAccount: true, label: 'e-mail' } },
        { APP_TELEGRAM_TOKEN__B: 't' },
        { prefix: 'APP_' },
      ),
    )
    expect(error.code).toBe('single_account')
    expect(error.message).toBe(
      'APP_TELEGRAM_TOKEN__B: e-mail runs one account; a labelled e-mail account is not supported',
    )
    expect(error.subject).toBe('APP_TELEGRAM_TOKEN__B')
  })

  it('refuses a malformed or reserved label as labelledAccounts does', () => {
    expect(
      refusal(() =>
        resolveEnvChannels({ telegram }, { APP_TELEGRAM_TOKEN__alerts: 't' }, { prefix: 'APP_' }),
      ).code,
    ).toBe('invalid_account_label')
    expect(
      refusal(() =>
        resolveEnvChannels({ telegram }, { APP_TELEGRAM_TOKEN__DEFAULT: 't' }, { prefix: 'APP_' }),
      ).code,
    ).toBe('reserved_account_label')
  })

  it('reads renamed and app-required keys, and masks only secret fields under mask secret', () => {
    const spec: EnvChannelSpec = {
      descriptor: descriptor('irc', [
        field('host', 'IRC_HOST', true, false),
        field('serverKey', 'IRC_SERVER_KEY', false),
        field('nick', 'IRC_NICK', false, false),
      ]),
      keys: ['host', 'serverKey', 'nick'],
      rename: { host: 'CHAT_HOST' },
      require: ['nick'],
      mask: 'secret',
    }
    expect(
      resolveEnvChannels({ irc: spec }, { APP_CHAT_HOST: 'h' }, { prefix: 'APP_' }).skipped,
    ).toEqual([{ platform: 'irc', missing: ['APP_IRC_NICK'] }])
    const resolved = resolveEnvChannels(
      { irc: spec },
      { APP_CHAT_HOST: 'h', APP_IRC_NICK: 'bot', APP_IRC_SERVER_KEY: 'key-value' },
      { prefix: 'APP_' },
    )
    expect(resolved.configured).toEqual([
      { platform: 'irc', settings: { host: 'h', nick: 'bot', serverKey: 'key-value' } },
    ])
    expect(resolved.secrets).toEqual(['key-value'])
  })

  it('runs a flagged platform only when its flag is set, and masks nothing under mask none', () => {
    const spec: EnvChannelSpec = {
      descriptor: descriptor('imessage', [field('cliPath', 'IMESSAGE_CLI_PATH', false)]),
      keys: ['cliPath'],
      enabledBy: 'APP_IMESSAGE_ENABLED',
      mask: 'none',
    }
    expect(
      resolveEnvChannels(
        { imessage: spec },
        { APP_IMESSAGE_CLI_PATH: '/bin/imsg' },
        { prefix: 'APP_' },
      ).skipped,
    ).toEqual([{ platform: 'imessage', missing: ['APP_IMESSAGE_ENABLED'] }])
    const resolved = resolveEnvChannels(
      { imessage: spec },
      { APP_IMESSAGE_ENABLED: '1', APP_IMESSAGE_CLI_PATH: '/bin/imsg' },
      { prefix: 'APP_' },
    )
    expect(resolved.configured).toEqual([
      { platform: 'imessage', settings: { cliPath: '/bin/imsg' } },
    ])
    expect(resolved.secrets).toEqual([])
  })

  it('lets a custom reader replace the descriptor, and keeps a shared variable unlabelled when it is missing', () => {
    const spec: EnvChannelSpec = {
      ...telegram,
      extraVariables: ['APP_BACKEND'],
      readAccount: (env, account) => {
        if (env.APP_BACKEND !== 'local') return undefined
        if (env.APP_STATE_DIR === undefined) return { missing: ['APP_BACKEND', 'APP_STATE_DIR'] }
        return { settings: { dir: `${env.APP_STATE_DIR}/${account}` }, secrets: [] }
      },
    }
    expect(
      resolveEnvChannels(
        { telegram: spec },
        { APP_BACKEND: 'local', APP_STATE_DIR: '/s' },
        { prefix: 'APP_' },
      ).configured,
    ).toEqual([{ platform: 'telegram', settings: { dir: '/s/default' } }])
    const error = refusal(() =>
      resolveEnvChannels({ telegram: spec }, { APP_BACKEND__B: 'local' }, { prefix: 'APP_' }),
    )
    expect(error.message).toBe('telegram@b is missing APP_BACKEND__B, APP_STATE_DIR')
  })

  it('skips on what checkSettings reports missing, and lets its own error through unchanged', () => {
    const skipping: EnvChannelSpec = { ...telegram, checkSettings: () => ['APP_ALLOW_FROM'] }
    expect(
      resolveEnvChannels({ telegram: skipping }, { APP_TELEGRAM_TOKEN: 't' }, { prefix: 'APP_' }),
    ).toEqual({
      configured: [],
      skipped: [{ platform: 'telegram', missing: ['APP_ALLOW_FROM'] }],
      secrets: [],
    })
    class AppError extends Error {}
    const refusing: EnvChannelSpec = {
      ...telegram,
      checkSettings: () => {
        throw new AppError('refused by the app')
      },
    }
    expect(() =>
      resolveEnvChannels({ telegram: refusing }, { APP_TELEGRAM_TOKEN: 't' }, { prefix: 'APP_' }),
    ).toThrow(AppError)
  })

  it('reads platforms in the order of the spec table', () => {
    const resolved = resolveEnvChannels(
      { slack, telegram },
      { APP_TELEGRAM_TOKEN: 't', APP_SLACK_BOT_TOKEN: 'b', APP_SLACK_APP_TOKEN: 'a' },
      { prefix: 'APP_' },
    )
    expect(resolved.configured.map((entry) => entry.platform)).toEqual(['slack', 'telegram'])
  })
})

describe('envChannelVariables and requiredEnvChannelVariables', () => {
  it('lists every variable a platform reads, and the ones it needs to run', () => {
    const spec: EnvChannelSpec = {
      ...slack,
      extraVariables: ['APP_SLACK_MODE'],
      rename: { appToken: 'SLACK_SOCKET_TOKEN' },
    }
    expect(envChannelVariables(spec, 'APP_')).toEqual([
      'APP_SLACK_BOT_TOKEN',
      'APP_SLACK_SOCKET_TOKEN',
      'APP_SLACK_MODE',
    ])
    expect(requiredEnvChannelVariables(spec, 'APP_')).toEqual([
      'APP_SLACK_BOT_TOKEN',
      'APP_SLACK_SOCKET_TOKEN',
    ])
    expect(requiredEnvChannelVariables({ ...spec, enabledBy: 'APP_SLACK_ON' }, 'APP_')).toEqual([
      'APP_SLACK_ON',
    ])
  })
})
