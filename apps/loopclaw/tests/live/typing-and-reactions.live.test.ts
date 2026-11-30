import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-106 against a real model: what a platform is shown while a real turn runs follows that
 * platform's own settings. The platform is a stand-in that records the typing indicator and the
 * reactions it is asked for. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('typing')
afterAll(() => processes.cleanup())

/** One real turn on an instance with `env`; what the platform was shown, without repeats of the typing renewal. */
async function shownWith(sender: string, env: Readonly<Record<string, string>>): Promise<{ reply: string; shown: string[] }> {
  let file = ''
  const [reply] = await processes.chat({
    sender,
    texts: ['Reply with the single word: pong'],
    env,
    envFor: ({ state }) => ({ LOOPCLAW_LIVE_SHOWN_FILE: (file = join(state, 'shown.json')) }),
  })
  return { reply: reply ?? '', shown: [...new Set(JSON.parse(readFileSync(file, 'utf8')) as string[])] }
}

describe.skipIf(!LIVE)('typing and reactions per platform against a real model (OC-106)', () => {
  it('a platform shows typing and the instance-wide reaction by default', { timeout: 200_000 }, async () => {
    requireLiveModel()
    const { reply, shown } = await shownWith('live-typing-default', { LOOPCLAW_ACK_REACTION: '👀' })
    expect(reply.toLowerCase()).toContain('pong')
    expect([...shown].sort()).toEqual(['react:👀', 'typing'])
  })

  it('the settings of one platform win there: its typing off and its own emoji', { timeout: 200_000 }, async () => {
    requireLiveModel()
    const { reply, shown } = await shownWith('live-typing-own', {
      LOOPCLAW_ACK_REACTION: '👀',
      LOOPCLAW_ACK_REACTION_TELEGRAM: '🫡',
      LOOPCLAW_TYPING_TELEGRAM: 'off',
    })
    expect(reply.toLowerCase()).toContain('pong')
    expect(shown).toEqual(['react:🫡'])
  })

  it('a platform switched off for both shows nothing, and the turn is still answered', { timeout: 200_000 }, async () => {
    requireLiveModel()
    const { reply, shown } = await shownWith('live-typing-off', {
      LOOPCLAW_ACK_REACTION: '👀',
      LOOPCLAW_ACK_REACTION_TELEGRAM: 'off',
      LOOPCLAW_TYPING: 'off',
    })
    expect(reply.toLowerCase()).toContain('pong')
    expect(shown).toEqual([])
  })
})
