import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { say } from './memory-sdk-support.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

const state = (): string => mkdtempSync(join(tmpdir(), 'loopclaw-thinking-'))

// Each case uses its own sender: the SDK keeps an opened session by id, and a second case on the
// same sender would be answered by the agent the first one built.

describe('LOOPCLAW_THINKING', () => {
  // The level used to be handed to the SDK under a key the SDK does not read, so the request the
  // provider received was the same with and without it.
  it('puts the reasoning effort in the request the provider receives', async () => {
    const stub = await say(state(), 'telegram', '7', false, { LOOPCLAW_THINKING: 'high' })
    try {
      expect(stub.requests[0]).toMatchObject({ reasoning_effort: 'high' })
    } finally {
      await stub.close()
    }
  })

  it('asks for no reasoning when the level is off', async () => {
    const stub = await say(state(), 'telegram', '8', false, { LOOPCLAW_THINKING: 'off' })
    try {
      expect(Object.keys(stub.requests[0] ?? {})).not.toContain('reasoning_effort')
      expect(Object.keys(stub.requests[0] ?? {})).not.toContain('reasoning')
    } finally {
      await stub.close()
    }
  })
})
