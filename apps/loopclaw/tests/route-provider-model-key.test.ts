import { describe, expect, it } from 'vitest'

import { agentOptionsFor } from '../src/control-plane/agent-factory.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readControlPlaneSettings, requireModel } from '../src/control-plane/settings.js'

// Key shapes the SDK's `providerFromApiKeyPrefix` attributes to their vendor; none is a real key.
const ANTHROPIC_KEY = 'sk-ant-api03-route-test'
const OPENAI_KEY = 'sk-proj-route-test'
const OPENROUTER_KEY = 'sk-or-v1-route-test'
const HF_KEY = 'hf_route_test'

function refusalOf(env: Record<string, string>): LoopClawConfigError {
  try {
    requireModel(env as never)
  } catch (error) {
    if (error instanceof LoopClawConfigError) return error
    throw error
  }
  throw new Error('expected requireModel to refuse')
}

describe("a model route on a provider's own key", () => {
  it('starts an anthropic/ model with only ANTHROPIC_API_KEY set', () => {
    const env = { LOOPCLAW_MODEL: 'anthropic/claude-sonnet-4-5', ANTHROPIC_API_KEY: ANTHROPIC_KEY, LOOPCLAW_PORT: '0' }
    expect(requireModel(env as never)).toEqual({ model: 'anthropic/claude-sonnet-4-5', modelKey: ANTHROPIC_KEY })
    expect(readControlPlaneSettings(env as never).modelKey).toBe(ANTHROPIC_KEY)
    expect(agentOptionsFor(env as never).apiKey).toBe(ANTHROPIC_KEY)
  })

  it('reads every key variable the SDK profile lists for the provider, in its order', () => {
    expect(requireModel({ LOOPCLAW_MODEL: 'huggingface/Qwen/Qwen2.5-7B-Instruct', HF_TOKEN: HF_KEY } as never).modelKey).toBe(HF_KEY)
    expect(
      requireModel({ LOOPCLAW_MODEL: 'huggingface/Qwen/Qwen2.5-7B-Instruct', HUGGINGFACE_API_KEY: HF_KEY } as never).modelKey,
    ).toBe(HF_KEY)
  })

  it('keeps LOOPZERO_API_KEY and OPENROUTER_API_KEY first when they are set', () => {
    const env = { LOOPCLAW_MODEL: 'anthropic/claude-sonnet-4.5', ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENROUTER_API_KEY: OPENROUTER_KEY }
    expect(requireModel(env as never).modelKey).toBe(OPENROUTER_KEY)
  })

  it("refuses a route with no key, naming the provider's own variable", () => {
    const refusal = refusalOf({ LOOPCLAW_MODEL: 'anthropic/claude-sonnet-4-5' })
    expect(refusal.variable).toBe('ANTHROPIC_API_KEY')
    expect(refusal.message).toContain('ANTHROPIC_API_KEY')
    expect(refusal.message).toContain('OPENROUTER_API_KEY')
  })

  it('names every key variable of a provider that has several', () => {
    const refusal = refusalOf({ LOOPCLAW_MODEL: 'huggingface/Qwen/Qwen2.5-7B-Instruct' })
    expect(refusal.variable).toBe('HF_TOKEN')
    expect(refusal.message).toContain('HUGGINGFACE_API_KEY')
  })

  it("refuses a key of another vendor in the provider's variable, without printing it", () => {
    const refusal = refusalOf({ LOOPCLAW_MODEL: 'anthropic/claude-sonnet-4-5', ANTHROPIC_API_KEY: OPENAI_KEY })
    expect(refusal.variable).toBe('ANTHROPIC_API_KEY')
    expect(refusal.message).not.toContain(OPENAI_KEY)
  })

  it('still refuses a provider the SDK does not know, naming the default keys', () => {
    const refusal = refusalOf({ LOOPCLAW_MODEL: 'openai-codex/gpt-5' })
    expect(refusal.variable).toBe('LOOPZERO_API_KEY')
  })
})

describe('the Muse route (meta/), which signs in through the local muse CLI', () => {
  it('needs no key and is never handed a cloud key', () => {
    expect(requireModel({ LOOPCLAW_MODEL: 'meta/muse-spark-1.3' } as never).modelKey).toBe('local')
    const withCloudKeys = { LOOPCLAW_MODEL: 'meta/muse-spark-1.3', OPENROUTER_API_KEY: OPENROUTER_KEY, LOOPZERO_API_KEY: 'lz-key' }
    expect(requireModel(withCloudKeys as never).modelKey).toBe('local')
    expect(agentOptionsFor(withCloudKeys as never).apiKey).toBe('local')
  })

  it('treats the muse/ alias the same way', () => {
    expect(requireModel({ LOOPCLAW_MODEL: 'muse/muse-spark-1.3', OPENROUTER_API_KEY: OPENROUTER_KEY } as never).modelKey).toBe('local')
  })
})
