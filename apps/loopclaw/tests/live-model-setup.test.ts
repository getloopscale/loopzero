import { describe, expect, it } from 'vitest'

import { normalizeCiLiveModel } from './support/live-model-setup.js'

function run(env: Record<string, string | undefined>): string | undefined {
  normalizeCiLiveModel(env)
  return env.LOOPCLAW_MODEL
}

describe('normalizeCiLiveModel', () => {
  const model = 'google/gemini-2.5-flash'

  it('routes the live check through OpenRouter in CI', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPCLAW_LIVE: '1', LOOPCLAW_MODEL: model })).toBe(`openrouter/${model}`)
  })

  it('routes the container check through OpenRouter in CI', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPCLAW_CONTAINER: '1', LOOPCLAW_MODEL: model })).toBe(`openrouter/${model}`)
  })

  it('keeps an already prefixed id', () => {
    expect(run({ GITHUB_ACTIONS: 'true', LOOPCLAW_LIVE: '1', LOOPCLAW_MODEL: `openrouter/${model}` })).toBe(`openrouter/${model}`)
  })

  // The live jobs run on a ChatGPT login since 2026-12-19: its route is the SDK's own, not OpenRouter's.
  it.each(['LOOPCLAW_LIVE', 'LOOPCLAW_CONTAINER'])('keeps a ChatGPT subscription id under %s in CI', (flag) => {
    expect(run({ GITHUB_ACTIONS: 'true', [flag]: '1', LOOPCLAW_MODEL: 'openai-chatgpt/gpt-5.6-luna' })).toBe('openai-chatgpt/gpt-5.6-luna')
  })

  it('leaves local runs and non-live runs alone', () => {
    expect(run({ LOOPCLAW_LIVE: '1', LOOPCLAW_MODEL: model })).toBe(model)
    expect(run({ GITHUB_ACTIONS: 'true', LOOPCLAW_MODEL: model })).toBe(model)
    expect(run({ GITHUB_ACTIONS: 'true', LOOPCLAW_LIVE: '1' })).toBeUndefined()
  })
})
