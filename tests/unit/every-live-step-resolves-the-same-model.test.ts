import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LIVE_MODEL as LOOPCODE_DEFAULT,
  liveCredentialNames as credentialNamesInLoopCode,
  resolveLiveModel as resolveInLoopCode,
  resolveSdkLiveModel as resolveSdkInLoopCode,
} from '../../apps/loopcode/packages/agent/tests/live/live-model.js'
import { DEFAULT_LIVE_MODEL as PREFLIGHT_DEFAULT } from '../../.github/actions/live-model/live-model-preflight.mjs'
import {
  DEFAULT_LIVE_MODEL,
  isSubscriptionModel,
  liveCredentialNames,
  resolveLiveModel,
  resolveSdkLiveModel,
} from '../../.github/actions/live-model/live-model.mjs'

/**
 * The live-model job sets one `LIVE_MODEL` for the preflight and both live steps (B-415, CX-3).
 * One variable is one model only if every reader resolves it the same way: the preflight trimmed
 * it and fell back to the default, while the live files sent `process.env.LIVE_MODEL ?? default`
 * verbatim, so a whitespace-only value reached the provider as a model id (review F-dom-1, plan
 * panel round 3). Every reader now goes through `resolveLiveModel`.
 */
const CASES: [Record<string, string | undefined>, string][] = [
  [{}, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '   ' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: '\t\n ' }, DEFAULT_LIVE_MODEL],
  [{ LIVE_MODEL: 'anthropic/claude-x' }, 'anthropic/claude-x'],
  [{ LIVE_MODEL: '  anthropic/claude-x \n' }, 'anthropic/claude-x'],
]

describe('resolveLiveModel', () => {
  it.each(CASES)('resolves %j to %j', (env, model) => {
    expect(resolveLiveModel(env)).toBe(model)
  })

  // The OpenRouter key's monthly limit ran out on 2026-12-19, and the live jobs moved to the owner's
  // ChatGPT login; gpt-5.6-luna is a model that login answers (gpt-5.4 and gpt-5.5 do not).
  it('defaults to the ChatGPT subscription route', () => {
    expect(DEFAULT_LIVE_MODEL).toBe('openai-chatgpt/gpt-5.6-luna')
    expect(isSubscriptionModel(DEFAULT_LIVE_MODEL)).toBe(true)
  })

  it('is the default the preflight exports, and the one LoopCode restates', () => {
    expect(PREFLIGHT_DEFAULT).toBe(DEFAULT_LIVE_MODEL)
    expect(LOOPCODE_DEFAULT).toBe(DEFAULT_LIVE_MODEL)
  })

  // LoopCode reaches loopzero only through published entry points, so it restates the resolver
  // (D9, D11). Restated is only safe while it agrees, case for case.
  it.each(CASES)('agrees with LoopCode on %j', (env, model) => {
    expect(resolveInLoopCode(env)).toBe(model)
  })
})

describe('resolveSdkLiveModel', () => {
  it.each([
    [{}, DEFAULT_LIVE_MODEL],
    [{ LIVE_MODEL: ' openai-chatgpt/gpt-6-luna ' }, 'openai-chatgpt/gpt-6-luna'],
    [{ LIVE_MODEL: '  anthropic/claude-x ' }, 'openrouter/anthropic/claude-x'],
    [{ LIVE_MODEL: 'openrouter/anthropic/claude-x' }, 'openrouter/anthropic/claude-x'],
  ] as [Record<string, string | undefined>, string][])('resolves %j to %j', (env, model) => {
    expect(resolveSdkLiveModel(env)).toBe(model)
  })
})

/**
 * Which variables hold the credential of the job's model: the login's directory on the ChatGPT
 * route, the provider keys otherwise. The live-suite guards fail a required run with none of them
 * set, so a subscription job without its login is red by name, never skipped green.
 */
const KEY_NAMES = ['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY'] as const
const CREDENTIAL_CASES: [Record<string, string | undefined>, readonly string[]][] = [
  [{}, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: '  ' }, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: 'openai-chatgpt/gpt-6-luna' }, ['LOOPZERO_AUTH_HOME']],
  [{ LIVE_MODEL: 'anthropic/claude-x' }, KEY_NAMES],
  [{ LIVE_MODEL: 'openrouter/openai-chatgpt/x' }, KEY_NAMES],
]

describe('liveCredentialNames', () => {
  it.each(CREDENTIAL_CASES)('names the credential of %j as %j', (env, names) => {
    expect(liveCredentialNames(env, KEY_NAMES)).toEqual(names)
  })

  it.each(CREDENTIAL_CASES)('agrees with LoopCode on %j', (env, names) => {
    expect(credentialNamesInLoopCode(env, KEY_NAMES)).toEqual(names)
  })
})

describe('LoopCode resolveSdkLiveModel', () => {
  it('routes an OpenRouter key through OpenRouter', () => {
    expect(resolveSdkInLoopCode('google/gemini-2.5-flash', 'OPENROUTER_API_KEY')).toBe(
      'openrouter/google/gemini-2.5-flash',
    )
    expect(resolveSdkInLoopCode('openrouter/x/y', 'OPENROUTER_API_KEY')).toBe('openrouter/x/y')
  })

  it('keeps the model for another provider key', () => {
    expect(resolveSdkInLoopCode('anthropic/claude-x', 'ANTHROPIC_API_KEY')).toBe(
      'anthropic/claude-x',
    )
  })
})
