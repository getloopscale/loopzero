import { describe, expect, it } from 'vitest'

import { classifyTurnError } from '../src/webchat/create-run.js'

/** A provider failure leaves the WebChat with a code the page can act on (getloopscale/loopzero#48). */
describe('classifyTurnError', () => {
  it.each([
    ['openrouter API error: auth_failed (HTTP 401): User not found.', 'provider_auth_failed'],
    ['openrouter API error: quota_exceeded (HTTP 402): This request requires more credits', 'provider_quota_exceeded'],
    ['anthropic API error: rate_limit (HTTP 429): slow down', 'provider_rate_limited'],
    ['openai API error: model_unavailable (HTTP 503): overloaded', 'provider_model_unavailable'],
    ['gemini API error: context_too_long (HTTP 400): too many tokens', 'provider_context_too_long'],
    ['the turn failed: openrouter API error: auth_failed (HTTP 401): User not found.', 'provider_auth_failed'],
  ])('names %s as %s', (message, code) => {
    const event = { type: 'error', code: 'AGENT_ERROR', message, retryable: false }

    expect(classifyTurnError(event).code).toBe(code)
  })

  it('names a fallback chain by the primary model failure', () => {
    const message =
      'Every model failed before producing output: openrouter/anthropic/claude-sonnet-5.5 (auth_failed), openrouter/anthropic/claude-haiku-5.5 (auth_failed)'
    const event = { type: 'error', code: 'AGENT_ERROR', message, retryable: false }

    expect(classifyTurnError(event).code).toBe('provider_auth_failed')
  })

  it('names a mixed fallback chain by its first model', () => {
    const message =
      'Every model failed before producing output: openrouter/acme/a (quota_exceeded), openrouter/acme/b (model_unavailable)'
    const event = { type: 'error', code: 'AGENT_ERROR', message, retryable: false }

    expect(classifyTurnError(event).code).toBe('provider_quota_exceeded')
  })

  it('keeps the code of a fallback chain whose primary failure has no mapping', () => {
    const message = 'Every model failed before producing output: openrouter/acme/a (unknown), openrouter/acme/b (auth_failed)'
    const event = { type: 'error', code: 'AGENT_ERROR', message, retryable: false }

    expect(classifyTurnError(event).code).toBe('AGENT_ERROR')
  })

  it('keeps the code of an error it cannot name', () => {
    const event = { type: 'error', code: 'turn_failed', message: 'the turn failed: ECONNRESET', retryable: false }

    expect(classifyTurnError(event)).toEqual(event)
  })

  it('keeps an SDK code it has no mapping for', () => {
    const event = { type: 'error', code: 'AGENT_ERROR', message: 'openrouter API error: server_error (HTTP 500): oops' }

    expect(classifyTurnError(event).code).toBe('AGENT_ERROR')
  })

  it('leaves events other than errors alone', () => {
    const event = { type: 'text_delta', content: 'API error: auth_failed (HTTP 401)' }

    expect(classifyTurnError(event)).toBe(event)
  })
})
