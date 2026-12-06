import { createHash, randomBytes } from 'node:crypto'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-157 against a real model and xAI's real sandbox: an owner asks, in a direct message, for the
 * SHA-256 of a random string, which no model can compute from memory, and the reply has to carry
 * the digest the test computes itself. The chat platform is a stand-in for Telegram.
 *
 * Each run spends money: xAI bills each code execution call plus the model's tokens. Runs only with
 * LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_XAI=1, XAI_API_KEY, LOOPCLAW_MODEL and a model key, so an exported
 * xAI key alone never triggers a paid call. The key is never printed.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_XAI === '1'
const XAI_KEY = (process.env.XAI_API_KEY ?? '').trim()
const processes = chatProcesses('xai-code-execution')
afterAll(() => processes.cleanup())

describe.skipIf(!LIVE || XAI_KEY === '')('code_execution in xAI\'s sandbox from an owner\'s direct message (OC-157)', () => {
  it('an owner gets a digest only running code could produce', { timeout: 300_000, retry: 1 }, async () => {
    requireLiveModel()
    const input = `loopclaw-${randomBytes(6).toString('hex')}`
    const digest = createHash('sha256').update(input).digest('hex')

    const [reply] = await processes.chat({
      sender: 'live-xai',
      texts: [
        `Use your code_execution tool to compute the SHA-256 hex digest of the exact string "${input}" (UTF-8, no newline). Reply with the first 16 hex characters of the digest and nothing else.`,
      ],
      env: { LOOPCLAW_XAI_CODE_EXECUTION: 'on', XAI_API_KEY: XAI_KEY },
    })

    expect(reply ?? '', `reply: ${reply ?? ''}`).toContain(digest.slice(0, 16))
    expect(reply ?? '').not.toContain(XAI_KEY)
  })
})
