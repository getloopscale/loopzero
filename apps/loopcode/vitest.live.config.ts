import { assertProviderKeyWhenRequired, LIVE_KEY_NAMES } from 'loopzero-agents/testing'
import { defineConfig } from 'vitest/config'

import { liveCredentialNames } from './packages/agent/tests/live/live-model.js'

// Fails the run at config load under LOOPZERO_LIVE_REQUIRED=1 with no credential for the job's model:
// the login's directory (LOOPZERO_AUTH_HOME) on the ChatGPT route, a provider key on any other.
assertProviderKeyWhenRequired(process.env, { names: liveCredentialNames(process.env, LIVE_KEY_NAMES) })

/**
 * Live proof run by the live-model CI job (B-407, B-415): the A2A call reaches a REAL provider, so
 * the job runs it with a credential and `LOOPZERO_LIVE_REQUIRED=1`, and an absent one fails the run
 * instead of skipping green. The deterministic suite (`vitest.config.ts`) still collects the same
 * file and skips it when no credential is set.
 *
 * Only the A2A test: `one-real-turn.test.ts`, the other file under `tests/live/`, needs a local
 * ollama server rather than a provider credential, and the CI job has none.
 */
export default defineConfig({
  test: {
    include: ['packages/agent/tests/live/an-a2a-call-reaches-a-real-model.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
  },
})
