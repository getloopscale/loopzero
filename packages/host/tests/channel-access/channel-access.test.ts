import type { ChannelDescriptor, PlatformName, SenderIdentity } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  ChannelAccessError,
  createSenderTrust,
  isChannelOwner,
  readChannelAccessPolicy,
  requireBroadcastChannelsConfigured,
  runtimeAllowlistKey,
} from '../../src/channel-access/index.js'
import type { SenderTrust } from '../../src/channel-access/index.js'

/** A socket descriptor shaped like the published `ChannelDescriptor`, with the given sender identity. */
function descriptor(
  platform: PlatformName,
  senderIdentity: SenderIdentity | undefined,
  variants?: Readonly<Record<string, ChannelDescriptor>>,
): ChannelDescriptor {
  return {
    platform,
    transport: 'socket',
    config: [],
    ...(senderIdentity === undefined ? {} : { senderIdentity }),
    ...(variants === undefined ? {} : { variants }),
    create: () => {
      throw new Error('not built in these tests')
    },
  }
}

/**
 * The platforms whose published descriptors do not declare an authenticated sender (gateway
 * 0.1.1 and its adapters): e-mail and SMS name what is forgeable, the other five declare nothing.
 */
const REFUSED: ReadonlyArray<readonly [PlatformName, SenderIdentity | undefined]> = [
  ['email', { unauthenticated: 'an email From header is written by the sender and can be forged' }],
  ['sms', { unauthenticated: 'the caller id of a text message' }],
  ['imessage', undefined],
  ['raft', undefined],
  ['irc', undefined],
  ['nextcloud_talk', undefined],
  ['nostr', undefined],
]

const TRUSTED: readonly PlatformName[] = ['telegram', 'discord', 'slack', 'matrix']

const TRUST = createSenderTrust([
  ...TRUSTED.map((platform) => descriptor(platform, 'authenticated')),
  ...REFUSED.map(([platform, identity]) => descriptor(platform, identity)),
])

const BASE = { APP_OWNERS: 'telegram:42', APP_STATE_DIR: '/state' }

function read(env: Record<string, string | undefined>, trust: SenderTrust = TRUST) {
  return readChannelAccessPolicy(env, { prefix: 'APP_', trust })
}

/** The `ChannelAccessError` `run` throws, so a test asserts its code, variable and message. */
function refusal(run: () => unknown): ChannelAccessError {
  try {
    run()
  } catch (error) {
    if (error instanceof ChannelAccessError) return error
    throw error
  }
  throw new Error('expected a ChannelAccessError')
}

describe('createSenderTrust', () => {
  it('trusts exactly the platforms whose descriptor declares an authenticated sender', () => {
    for (const platform of TRUSTED) expect(TRUST.authenticates(platform), platform).toBe(true)
    for (const [platform] of REFUSED) expect(TRUST.authenticates(platform), platform).toBe(false)
  })

  it('does not trust a platform no descriptor names', () => {
    expect(TRUST.authenticates('carrier_pigeon')).toBe(false)
    expect(TRUST.authenticates('')).toBe(false)
    expect(TRUST.knows('carrier_pigeon')).toBe(false)
  })

  it('distrusts a platform when one variant of its descriptor does not authenticate', () => {
    const trust = createSenderTrust([
      descriptor('whatsapp', 'authenticated', {
        cloud: descriptor('whatsapp', 'authenticated'),
        web: descriptor('whatsapp', undefined),
      }),
    ])
    expect(trust.authenticates('whatsapp')).toBe(false)
  })

  it('takes the descriptor text of what is forgeable, a generic one when it declares none, and the app wording over both', () => {
    expect(TRUST.doubtOf('sms')).toBe('the caller id of a text message')
    expect(TRUST.doubtOf('irc')).toBe('the sender id of a message on irc')
    expect(TRUST.doubtOf('telegram')).toBeUndefined()
    const worded = createSenderTrust([descriptor('irc', undefined)], {
      reasons: { irc: 'the nick of an IRC message' },
    })
    expect(worded.doubtOf('irc')).toBe('the nick of an IRC message')
  })

  it('refuses app wording for a platform its descriptor declares authenticated', () => {
    const error = refusal(() =>
      createSenderTrust([descriptor('telegram', 'authenticated')], {
        reasons: { telegram: 'anything' },
      }),
    )
    expect(error.code).toBe('reason_for_authenticated_platform')
  })

  it('refuses two descriptors of one platform that disagree', () => {
    const error = refusal(() =>
      createSenderTrust([descriptor('irc', 'authenticated'), descriptor('irc', undefined)]),
    )
    expect(error.code).toBe('conflicting_sender_identity')
  })
})

describe('readChannelAccessPolicy', () => {
  it('defaults to pairing, mention and the fallback refusal text', () => {
    const policy = read(BASE)
    expect([...policy.owners]).toEqual(['telegram:42'])
    expect(policy.dmPolicy).toBe('pairing')
    expect(policy.groupActivation).toBe('mention')
    expect(policy.refusalText).toBe('This assistant answers its owner only.')
    expect(policy.broadcastGroups).toEqual([])
    expect(Object.isFrozen(policy)).toBe(true)
  })

  it('requires at least one owner', () => {
    const error = refusal(() => read({ APP_STATE_DIR: '/state', APP_OWNERS: ' , ' }))
    expect(error.code).toBe('missing_owner')
    expect(error.variable).toBe('APP_OWNERS')
  })

  it('refuses a DM policy outside the four values and names the variable', () => {
    const error = refusal(() => read({ ...BASE, APP_DM_POLICY: 'everyone' }))
    expect(error.code).toBe('invalid_choice')
    expect(error.message).toBe('APP_DM_POLICY must be one of pairing, allowlist, open, disabled')
  })

  it('requires a state directory under pairing only', () => {
    expect(refusal(() => read({ APP_OWNERS: 'telegram:42' })).variable).toBe('APP_STATE_DIR')
    expect(read({ APP_OWNERS: 'telegram:42', APP_DM_POLICY: 'open' }).stateDir).toBeUndefined()
  })

  it('refuses an owner on an unknown platform naming the platform, never the id', () => {
    const error = refusal(() => read({ ...BASE, APP_OWNERS: 'pager:secret-id' }))
    expect(error.code).toBe('unknown_platform')
    expect(error.message).toContain('pager')
    expect(error.message).not.toContain('secret-id')
  })

  it('keeps the colons of a matrix id and reads a labelled broadcast member', () => {
    const policy = read({
      ...BASE,
      APP_OWNERS: 'matrix:@a:hs.org',
      APP_BROADCAST_GROUPS: 'home=matrix:!r:hs.org,telegram@alerts:-100',
    })
    expect([...policy.owners]).toEqual(['matrix:@a:hs.org'])
    expect(policy.broadcastGroups[0]?.members).toEqual([
      { platform: 'matrix', channelId: '!r:hs.org' },
      { platform: 'telegram', account: 'alerts', channelId: '-100' },
    ])
  })

  it('refuses a one-member group, a repeated group name and a channel in two groups', () => {
    expect(refusal(() => read({ ...BASE, APP_BROADCAST_GROUPS: 'a=telegram:1' })).code).toBe(
      'invalid_group',
    )
    expect(
      refusal(() =>
        read({ ...BASE, APP_BROADCAST_GROUPS: 'a=telegram:1,discord:2;a=slack:3,matrix:4' }),
      ).code,
    ).toBe('duplicate_group')
    expect(
      refusal(() =>
        read({ ...BASE, APP_BROADCAST_GROUPS: 'a=telegram:1,discord:2;b=telegram:1,slack:3' }),
      ).code,
    ).toBe('duplicate_group')
  })

  it('admits an access group on the named platform only, and refuses an undefined group', () => {
    const policy = read({
      ...BASE,
      APP_ACCESS_GROUPS: 'family=matrix:@a:hs,telegram:7',
      APP_ALLOWLIST: 'matrix:accessGroup:family,discord:9',
    })
    expect([...policy.allowed]).toEqual(['matrix:@a:hs', 'discord:9'])
    const error = refusal(() => read({ ...BASE, APP_ALLOWLIST: 'matrix:accessGroup:nope' }))
    expect(error.code).toBe('undefined_access_group')
    expect(error.message).toBe(
      'APP_ALLOWLIST names access group "nope", which APP_ACCESS_GROUPS does not define',
    )
  })
})

describe.each(REFUSED.map(([platform]) => platform))(
  'a %s sender, whose id nothing authenticates',
  (platform) => {
    const doubt = TRUST.doubtOf(platform)!

    it('cannot be an owner', () => {
      const error = refusal(() => read({ ...BASE, APP_OWNERS: `telegram:1,${platform}:forged-id` }))
      expect(error.code).toBe('unauthenticated_sender')
      expect(error.variable).toBe('APP_OWNERS')
      expect(error.message).toBe(
        `APP_OWNERS cannot name an ${platform} owner: ${doubt} is not authenticated, so anyone could write as the owner`,
      )
      expect(error.message).not.toContain('forged-id')
    })

    it('cannot be on the allowlist', () => {
      const error = refusal(() => read({ ...BASE, APP_ALLOWLIST: `${platform}:forged-id` }))
      expect(error.code).toBe('unauthenticated_sender')
      expect(error.message).toBe(
        `APP_ALLOWLIST cannot allow an ${platform} sender: ${doubt} is not authenticated, so anyone could write as an allowed sender`,
      )
    })

    it('cannot be an access group member', () => {
      const error = refusal(() => read({ ...BASE, APP_ACCESS_GROUPS: `g=${platform}:forged-id` }))
      expect(error.code).toBe('unauthenticated_sender')
      expect(error.variable).toBe('APP_ACCESS_GROUPS')
    })

    it('cannot be a broadcast group member', () => {
      const error = refusal(() =>
        read({ ...BASE, APP_BROADCAST_GROUPS: `g=${platform}:forged-id,telegram:1` }),
      )
      expect(error.code).toBe('unauthenticated_sender')
      expect(error.message).toBe(
        `APP_BROADCAST_GROUPS cannot list an ${platform} channel: ${doubt} is not authenticated, so anyone could write into the group`,
      )
    })

    it('cannot be allowed at runtime', () => {
      const error = refusal(() =>
        runtimeAllowlistKey(`${platform}:forged-id`, {
          trust: TRUST,
          prefix: 'APP_',
          appName: 'Demo',
        }),
      )
      expect(error.code).toBe('unauthenticated_sender')
      expect(error.message).toBe(
        `An ${platform} sender cannot be allowed: ${doubt} is not authenticated, so anyone could write as them.`,
      )
    })

    it('is never an owner, even when a policy lists it', () => {
      expect(
        isChannelOwner(
          { owners: new Set([`${platform}:forged-id`]) },
          TRUST,
          platform,
          'forged-id',
        ),
      ).toBe(false)
    })
  },
)

describe('isChannelOwner', () => {
  it('names an owner by platform and sender id on a trusted platform', () => {
    const policy = read({ ...BASE, APP_OWNERS: 'telegram:42,discord:7' })
    expect(isChannelOwner(policy, TRUST, 'telegram', '42')).toBe(true)
    expect(isChannelOwner(policy, TRUST, 'discord', '42')).toBe(false)
  })
})

describe('runtimeAllowlistKey', () => {
  const options = { trust: TRUST, prefix: 'APP_', appName: 'Demo' }

  it('keys an entry on a trusted platform', () => {
    expect(runtimeAllowlistKey(' telegram:99 ', options)).toBe('telegram:99')
  })

  it('refuses an entry with no platform, an unknown platform, no id, or an access group', () => {
    expect(refusal(() => runtimeAllowlistKey('99', options)).message).toBe(
      'An entry is platform:senderId, as in telegram:123456.',
    )
    expect(refusal(() => runtimeAllowlistKey('pager:1', options)).message).toMatch(
      /^"pager" is not a platform Demo knows; use one of telegram, /,
    )
    expect(refusal(() => runtimeAllowlistKey('telegram: ', options)).message).toBe(
      'The telegram entry has no sender id.',
    )
    expect(refusal(() => runtimeAllowlistKey('telegram:accessGroup:x', options)).message).toBe(
      'Access groups are set with APP_ACCESS_GROUPS and APP_ALLOWLIST, not here.',
    )
  })
})

describe('requireBroadcastChannelsConfigured', () => {
  const policy = read({ ...BASE, APP_BROADCAST_GROUPS: 'team=telegram@alerts:-100,discord:200' })

  it('refuses a group naming an account that is not configured', () => {
    const error = refusal(() =>
      requireBroadcastChannelsConfigured(policy, ['telegram', 'discord'], 'APP_'),
    )
    expect(error.code).toBe('unconfigured_channel')
    expect(error.message).toBe(
      'APP_BROADCAST_GROUPS group "team" names telegram@alerts, which is not configured',
    )
  })

  it('accepts a group whose accounts are all configured', () => {
    expect(() =>
      requireBroadcastChannelsConfigured(policy, ['telegram@alerts', 'discord'], 'APP_'),
    ).not.toThrow()
  })
})
