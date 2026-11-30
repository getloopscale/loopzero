/** OC-10: the nine further gateway adapters start from their own variables, like every other platform. */
import { describe, expect, it } from 'vitest'

import { adapterBuilders } from '../src/channels/adapter-factory.js'
import { platformAuthenticatesSender } from '../src/authorization/policy.js'
import { descriptorFor } from '../src/channels/platforms.js'
import { PLATFORMS, resolvePlatforms } from '../src/channels/platforms.js'

/** Each platform's required variables, with a value that is well formed for it. */
const ENVS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  irc: {
    LOOPCLAW_IRC_HOST: 'irc.example',
    LOOPCLAW_IRC_NICK: 'loopclaw',
    LOOPCLAW_IRC_CHANNELS: '#general',
  },
  nextcloud_talk: {
    LOOPCLAW_NEXTCLOUD_TALK_BASE_URL: 'https://cloud.example',
    LOOPCLAW_NEXTCLOUD_TALK_SECRET: 's'.repeat(40),
  },
  nostr: {
    LOOPCLAW_NOSTR_SECRET_KEY: 'a'.repeat(64),
    LOOPCLAW_NOSTR_RELAYS: 'wss://relay.example',
  },
  feishu_lark: {
    LOOPCLAW_FEISHU_LARK_APP_ID: `cli_${'0a'.repeat(8)}`,
    LOOPCLAW_FEISHU_LARK_APP_SECRET: 'app-secret',
  },
  synology_chat: {
    LOOPCLAW_SYNOLOGY_CHAT_BOT_TOKEN: 'bot-token',
    LOOPCLAW_SYNOLOGY_CHAT_INCOMING_URL: 'https://nas.example/webapi/entry.cgi?token=x',
  },
  twitch: {
    LOOPCLAW_TWITCH_ACCESS_TOKEN: 'access-token',
    LOOPCLAW_TWITCH_BOT_USER_ID: '1001',
    LOOPCLAW_TWITCH_BROADCASTER_USER_IDS: '2002',
  },
  zalo_personal: {
    LOOPCLAW_ZALO_PERSONAL_CREDENTIALS: '{"imei":"i","cookie":[],"userAgent":"ua"}',
  },
  clickclack: {
    LOOPCLAW_CLICKCLACK_BASE_URL: 'https://clickclack.example',
    LOOPCLAW_CLICKCLACK_TOKEN: 'cc-token',
    LOOPCLAW_CLICKCLACK_WORKSPACE_ID: 'ws-1',
    LOOPCLAW_CLICKCLACK_BOT_USER_ID: 'bot-1',
  },
  buzz: {
    LOOPCLAW_BUZZ_BASE_URL: 'https://buzz.example',
    LOOPCLAW_BUZZ_TOKEN: 'bz-token',
    LOOPCLAW_BUZZ_WORKSPACE_ID: 'ws-1',
    LOOPCLAW_BUZZ_BOT_USER_ID: 'bot-1',
  },
}

describe('the nine further platforms', () => {
  for (const [platform, env] of Object.entries(ENVS)) {
    it(`${platform} is configured by its variables and builds its adapter`, () => {
      const resolved = resolvePlatforms(env)
      expect(resolved.configured.map((entry) => entry.platform)).toEqual([platform])
      const [builder] = adapterBuilders(resolved.configured)
      expect(builder?.build().platform).toBe(platform)
    })

    it(`${platform} is skipped, naming each variable it lacks, without them`, () => {
      const skipped = resolvePlatforms({}).skipped.find((entry) => entry.platform === platform)
      expect(skipped?.missing).toEqual(Object.keys(env))
      expect(PLATFORMS.find((spec) => spec.platform === platform)?.variables).toEqual(
        Object.keys(env),
      )
    })
  }

  it('all nine run side by side from one environment, each with its own adapter', () => {
    const resolved = resolvePlatforms(
      Object.assign({}, ...Object.values(ENVS)) as Record<string, string>,
    )
    expect(resolved.configured.map((entry) => entry.platform)).toEqual(Object.keys(ENVS))
    expect(adapterBuilders(resolved.configured).map((builder) => builder.build().platform)).toEqual(
      Object.keys(ENVS),
    )
  })

  it('hides a secret value from the output mask list only when it is one', () => {
    const { secrets } = resolvePlatforms(ENVS.irc!)
    expect(secrets).not.toContain('#general')
    expect(
      resolvePlatforms({ ...ENVS.irc, LOOPCLAW_IRC_PASSWORD: 'server-pass' }).secrets,
    ).toContain('server-pass')
  })

  it('lets a sender be an owner only where the gateway descriptor declares the sender authenticated', () => {
    for (const platform of Object.keys(ENVS)) {
      const [entry] = resolvePlatforms(ENVS[platform]!).configured
      const declared =
        descriptorFor(entry!.platform, entry!.settings).senderIdentity === 'authenticated'
      expect(platformAuthenticatesSender(platform), platform).toBe(declared)
    }
    expect(platformAuthenticatesSender('irc')).toBe(false)
    expect(platformAuthenticatesSender('twitch')).toBe(true)
  })
})
