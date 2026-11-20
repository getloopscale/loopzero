import { describe, expect, it } from 'vitest'

import { normalizeCiLiveModel } from './support/live-model-setup.js'

function run(env: Record<string, string | undefined>): string | undefined {
  normalizeCiLiveModel(env)
  return env.LOOPBOT_MODEL
}

describe('normalizeCiLiveModel', () => {
  const model = 'google/gemini-2.5-flash'

  it('routes the live check through OpenRouter in CI', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPBOT_LIVE: '1', LOOPBOT_MODEL: model })).toBe(`openrouter/${model}`)
  })

  it('routes the container check through OpenRouter in CI', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPBOT_CONTAINER: '1', LOOPBOT_MODEL: model })).toBe(`openrouter/${model}`)
  })

  it('keeps an already prefixed id', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPBOT_LIVE: '1', LOOPBOT_MODEL: `openrouter/${model}` })).toBe(`openrouter/${model}`)
  })

  it('leaves local runs and non-live runs alone', () => {
    expect(run({ LOOPBOT_LIVE: '1', LOOPBOT_MODEL: model })).toBe(model)
    expect(run({ GITHUB_ACTIONS: 'true', LOOPBOT_MODEL: model })).toBe(model)
    expect(run({ GITHUB_ACTIONS: 'true', LOOPBOT_LIVE: '1' })).toBeUndefined()
  })
})
