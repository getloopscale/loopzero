import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'
import { skipKeyCheck } from './support/live-model.js'

/**
 * OC-47, the model list, against a real provider: the instance is started on a model the provider
 * no longer serves, with a fallback list whose first name is retired too and whose second is the
 * real model of this run. A turn is answered, so the list was walked in order. Runs only with
 * LOOPCLAW_LIVE=1, a key and an OpenRouter LOOPCLAW_MODEL.
 *
 * The two retired ids answered HTTP 404 "no longer available on OpenRouter" on 2026-11-30. An id
 * that never existed answers 400, which the SDK reads as a configuration mistake and does not
 * fall over from; LOOPCLAW_LIVE_RETIRED_MODELS names two other ids if these come back.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const KEY_SKIP = skipKeyCheck('model-fallback.live.test.ts', 'its retired models are OpenRouter ids and its key pool is OpenRouter keys', process.env, ['OPENROUTER_API_KEY'])
const processes = chatProcesses('fallback')
afterAll(() => processes.cleanup())

const [RETIRED_PRIMARY, RETIRED_FALLBACK] = (
  process.env.LOOPCLAW_LIVE_RETIRED_MODELS ?? 'openrouter/openai/gpt-4-32k-0314,openrouter/google/palm-2-chat-bison'
).split(',') as [string, string]

function requireOpenRouter(): string {
  requireLiveModel()
  const real = process.env.LOOPCLAW_MODEL!
  if (!real.startsWith('openrouter/')) throw new Error('this check needs an openrouter/ LOOPCLAW_MODEL: its retired ids are OpenRouter ids')
  return real
}

describe.skipIf(!LIVE || KEY_SKIP)('model fallback against a real provider', () => {
  it('a turn is answered by the second fallback when the primary and the first fallback are retired', { timeout: 300_000 }, async () => {
    const real = requireOpenRouter()
    const [reply] = await processes.chat({
      sender: 'live-fallback',
      texts: ['Reply with the single word: pong'],
      env: { LOOPCLAW_MODEL: RETIRED_PRIMARY, LOOPCLAW_MODEL_FALLBACK: `${RETIRED_FALLBACK}, ${real}` },
    })
    expect(reply?.toLowerCase()).toContain('pong')
  })

  it('the same turn fails when every name in the list is retired, so the answer above came from the list', { timeout: 300_000 }, async () => {
    requireOpenRouter()
    const [reply] = await processes.chat({
      sender: 'live-fallback-none',
      texts: ['Reply with the single word: pong'],
      env: { LOOPCLAW_MODEL: RETIRED_PRIMARY, LOOPCLAW_MODEL_FALLBACK: RETIRED_FALLBACK },
    })
    expect(reply?.toLowerCase()).not.toContain('pong')
  })
})

describe.skipIf(!LIVE || KEY_SKIP)('several keys of one provider against a real provider', () => {
  // A key the provider refuses with 401. It has the shape of a key and is nobody's.
  const REFUSED_KEY = `sk-or-v1-${'0'.repeat(64)}`

  it('a turn is answered on the second key when the provider refuses the first', { timeout: 300_000 }, async () => {
    requireOpenRouter()
    const working = process.env.OPENROUTER_API_KEY
    if (!working) throw new Error('this check needs OPENROUTER_API_KEY: the working key is the second of the pool')
    const [reply] = await processes.chat({
      sender: 'live-key-pool',
      texts: ['Reply with the single word: pong'],
      env: { LOOPZERO_API_KEY: '', OPENROUTER_API_KEY: REFUSED_KEY, LOOPCLAW_MODEL_KEYS: working },
    })
    expect(reply?.toLowerCase()).toContain('pong')
  })

  it('the same turn fails on the refused key alone, so the answer above came from the second key', { timeout: 300_000 }, async () => {
    requireOpenRouter()
    const [reply] = await processes.chat({
      sender: 'live-key-pool-none',
      texts: ['Reply with the single word: pong'],
      env: { LOOPZERO_API_KEY: '', OPENROUTER_API_KEY: REFUSED_KEY },
    })
    expect(reply?.toLowerCase()).not.toContain('pong')
  })
})
