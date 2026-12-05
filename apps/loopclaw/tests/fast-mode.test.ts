import { describe, expect, it } from 'vitest'

import { readFastMode } from '../src/agent/fast-model.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'

describe('readFastMode', () => {
  it('asks for the priority tier on a provider that has one, with no fast model', () => {
    for (const model of ['openrouter/google/gemini-2.5-flash-lite', 'openai/gpt-5', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-pro', 'gemini/gemini-2.5-flash']) {
      expect(readFastMode({ LOOPCLAW_MODEL: model }), model).toEqual({ serviceTier: 'priority' })
    }
  })

  it('carries the fast model and the tier when both apply', () => {
    expect(readFastMode({ LOOPCLAW_MODEL: 'openrouter/a/big', LOOPCLAW_FAST_MODEL: 'openrouter/a/small' })).toEqual({
      model: 'openrouter/a/small',
      serviceTier: 'priority',
    })
  })

  it('keeps only the fast model on a provider with no fast tier, and nothing when neither applies', () => {
    expect(readFastMode({ LOOPCLAW_MODEL: 'ollama/qwen2.5', LOOPCLAW_FAST_MODEL: 'ollama/qwen2.5:0.5b' })).toEqual({ model: 'ollama/qwen2.5:0.5b' })
    expect(readFastMode({ LOOPCLAW_MODEL: 'ollama/qwen2.5' })).toBeUndefined()
    expect(readFastMode({})).toBeUndefined()
  })

  it('still refuses a fast model of another provider', () => {
    expect(() => readFastMode({ LOOPCLAW_MODEL: 'openrouter/a/big', LOOPCLAW_FAST_MODEL: 'openai/gpt-5-mini' })).toThrow(LoopClawConfigError)
  })
})
