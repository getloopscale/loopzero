import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-48 against a real model: a conversation set to a thinking level the provider knows is
 * answered, and `/reasoning on` makes the chat carry the model's reasoning ahead of the answer,
 * which `/reasoning off` does not. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key, on a
 * model that returns its reasoning (the Gemini 2.5 family through OpenRouter did on 2026-11-30).
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const QUESTION = 'A farmer plants 17 rows of 23 trees and then removes 40 trees. How many trees remain? Think it through, then answer with the number alone.'
/** Fresh chats asked before the reasoning test gives up on the model sending any (#154). */
const REASONING_ATTEMPTS = 3
const processes = chatProcesses('thinking')
afterAll(() => processes.cleanup())

/** Every message the chat received after the question, the answer last. */
async function afterQuestion(sender: string, commands: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<string[]> {
  let file = ''
  await processes.chat({
    sender,
    texts: [...commands, QUESTION],
    env,
    envFor: ({ state }) => ({ LOOPCLAW_LIVE_SENT_FILE: (file = join(state, 'sent.json')) }),
  })
  const sent = JSON.parse(readFileSync(file, 'utf8')) as string[]
  // Each command is answered by one message.
  return sent.slice(commands.length)
}

describe.skipIf(!LIVE)('thinking levels against a real model', () => {
  // Whether the model streams a reasoning summary for a turn is its choice: `openai/gpt-5-mini`
  // sent none in about one turn of three on 2026-12-19, on loopzero-sdk 0.8 and 0.15 alike (#154).
  // So the question is asked in fresh chats until one carries reasoning, and the test fails only
  // when none of them does. Every answer must still be right.
  it('a chat set to xhigh with reasoning on is sent the reasoning, then the answer', { timeout: 900_000 }, async () => {
    requireLiveModel()
    const attempts: number[] = []
    for (let attempt = 1; attempt <= REASONING_ATTEMPTS; attempt += 1) {
      const messages = await afterQuestion(`live-thinking-on-${attempt}`, ['/think xhigh', '/reasoning on'])
      expect(messages.at(-1)).toContain('351')
      attempts.push(messages.length)
      if (messages.length > 1) break
    }
    expect(attempts.at(-1), `messages per attempt: ${attempts.join(', ')}`).toBeGreaterThan(1)
  })

  it('the same chat with reasoning off is sent the answer alone', { timeout: 300_000 }, async () => {
    requireLiveModel()
    const messages = await afterQuestion('live-thinking-off', ['/think xhigh', '/reasoning off'])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('351')
  })

  it('an instance started on the lowest and on the highest level answers', { timeout: 300_000 }, async () => {
    requireLiveModel()
    for (const level of ['minimal', 'max']) {
      const messages = await afterQuestion(`live-thinking-${level}`, [], { LOOPCLAW_THINKING: level })
      expect(messages.at(-1), level).toContain('351')
    }
  })
})
