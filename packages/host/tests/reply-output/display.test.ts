import { describe, expect, it } from 'vitest'

import {
  DisplayConfigError,
  readDisplayConfig,
  resolveDisplay,
  tierOf,
} from '../../src/reply-output/index.js'

const PREFIX = 'APP_DISPLAY_'

describe('tierOf', () => {
  it('maps platforms onto the four tiers by whether they edit a sent message', () => {
    expect(tierOf('discord')).toBe('high')
    expect(tierOf('telegram')).toBe('high')
    expect(tierOf('slack')).toBe('medium')
    expect(tierOf('teams')).toBe('medium')
    expect(tierOf('whatsapp')).toBe('low')
    expect(tierOf('line')).toBe('low')
    expect(tierOf('email')).toBe('minimal')
    expect(tierOf('sms')).toBe('minimal')
  })

  it('treats an unknown platform as the most conservative tier', () => {
    expect(tierOf('carrier-pigeon')).toBe('minimal')
  })
})

describe('resolveDisplay', () => {
  it('resolves each key from the tier when nothing overrides it', () => {
    expect(resolveDisplay('matrix')).toEqual({
      tool_progress: 'new',
      live_status: 'verb',
      show_reasoning: false,
      reasoning_style: 'plain',
      tool_preview_length: 40,
    })
    expect(resolveDisplay('email')).toMatchObject({ tool_progress: 'off', tool_preview_length: 0 })
  })

  it('applies a platform default over its tier', () => {
    expect(resolveDisplay('discord')).toMatchObject({
      tool_progress: 'all',
      reasoning_style: 'subtext',
    })
    expect(resolveDisplay('telegram').tool_progress).toBe('off')
    expect(resolveDisplay('slack').tool_progress).toBe('off')
  })

  it('shows no reasoning on any platform by default', () => {
    for (const platform of ['discord', 'telegram', 'slack', 'whatsapp', 'email', 'unknown']) {
      expect(resolveDisplay(platform).show_reasoning).toBe(false)
    }
  })

  it('prefers the platform override, then the global one, then the defaults', () => {
    const config = {
      global: { tool_progress: 'new', live_status: 'verb' },
      platforms: { telegram: { tool_progress: 'all' } },
    } as const
    expect(resolveDisplay('telegram', config)).toMatchObject({
      tool_progress: 'all',
      live_status: 'verb',
    })
    expect(resolveDisplay('slack', config).tool_progress).toBe('new')
  })
})

describe('readDisplayConfig', () => {
  it('reads global and per-platform overrides under the given prefix, ignoring case', () => {
    const config = readDisplayConfig(
      {
        APP_DISPLAY_LIVE_STATUS: 'Verb',
        APP_DISPLAY_TELEGRAM_TOOL_PROGRESS: 'all',
        APP_DISPLAY_SLACK_SHOW_REASONING: 'on',
        APP_DISPLAY_DISCORD_SHOW_REASONING: 'false',
      },
      { prefix: PREFIX },
    )
    expect(config).toEqual({
      global: { live_status: 'verb' },
      platforms: {
        telegram: { tool_progress: 'all' },
        slack: { show_reasoning: true },
        discord: { show_reasoning: false },
      },
    })
  })

  it('ignores blank values, unknown keys and unknown platforms', () => {
    const env = {
      APP_DISPLAY_TOOL_PROGRESS: '  ',
      APP_DISPLAY_CLEANUP_PROGRESS: 'maybe',
      APP_DISPLAY_TELEGRAMM_TOOL_PROGRESS: 'all',
      OTHER_DISPLAY_TOOL_PROGRESS: 'all',
    }
    expect(readDisplayConfig(env, { prefix: PREFIX })).toEqual({ global: {}, platforms: {} })
  })

  it.each([
    ['APP_DISPLAY_TOOL_PROGRESS', 'loud'],
    ['APP_DISPLAY_LIVE_STATUS', 'yes'],
    ['APP_DISPLAY_WHATSAPP_SHOW_REASONING', 'maybe'],
  ])('refuses %s=%s with a typed error naming the variable, not the value', (variable, value) => {
    let refusal: unknown
    try {
      readDisplayConfig({ [variable]: value }, { prefix: PREFIX })
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(DisplayConfigError)
    expect(refusal).toMatchObject({ code: 'invalid_display_setting', variable })
    expect((refusal as Error).message).toBe(`${variable}: unsupported value`)
  })
})
