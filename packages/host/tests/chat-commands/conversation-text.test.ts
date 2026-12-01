import type { SessionMessage } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { conversationText } from '../../src/chat-commands/index.js'

const user = (text: string): SessionMessage => ({ role: 'user', text })
const assistant = (text: string): SessionMessage => ({ role: 'assistant', text })

describe('conversationText', () => {
  it('writes one labelled block per message, under the title', () => {
    const result = conversationText([user('hello'), assistant('hi there')], {
      title: 'Conversation of today',
    })

    expect(result).toEqual({
      text: 'Conversation of today\n\nYou: hello\n\nAssistant: hi there',
      included: 2,
      omitted: 0,
    })
  })

  it('skips messages with no text, such as a tool round', () => {
    expect(conversationText([user('a'), assistant('  '), assistant('b')]).text).toBe(
      'You: a\n\nAssistant: b',
    )
  })

  it('keeps the newest messages that fit the limit and says how many were left out', () => {
    const messages = [
      user('first '.repeat(30)),
      assistant('second '.repeat(30)),
      user('third question'),
      assistant('third answer'),
    ]

    const result = conversationText(messages, { maxChars: 120 })

    expect(result.omitted).toBe(2)
    expect(result.included).toBe(2)
    expect(result.text).toBe(
      '(2 earlier messages left out to fit this chat)\n\nYou: third question\n\nAssistant: third answer',
    )
    expect(result.text.length).toBeLessThanOrEqual(120)
  })

  it('cuts a newest message that alone is too long at its start, keeping its last words', () => {
    const long = `${'x'.repeat(500)} the final words`

    const result = conversationText([user('q'), assistant(long)], { maxChars: 100 })

    expect(result.text.length).toBeLessThanOrEqual(100)
    expect(result.text.startsWith('(1 earlier message left out to fit this chat)\n\n…')).toBe(true)
    expect(result.text.endsWith('the final words')).toBe(true)
    expect(result).toMatchObject({ included: 1, omitted: 1 })
  })

  it('never starts a cut on half of a character', () => {
    const result = conversationText([assistant('😀'.repeat(200))], { maxChars: 81 })

    expect(result.text.length).toBeLessThanOrEqual(81)
    expect(/^…(😀)+$/u.test(result.text)).toBe(true)
  })

  it('names the speakers with the labels it is given', () => {
    expect(
      conversationText([user('a'), assistant('b')], {
        labels: { user: 'Paulo', assistant: 'Claw' },
      }).text,
    ).toBe('Paulo: a\n\nClaw: b')
  })

  it('refuses a limit too small to hold a message', () => {
    expect(() => conversationText([user('a')], { maxChars: 10 })).toThrow(RangeError)
    expect(() => conversationText([user('a')], { maxChars: 100.5 })).toThrow(RangeError)
  })

  it('is empty for a conversation with no message', () => {
    expect(conversationText([])).toEqual({ text: '', included: 0, omitted: 0 })
  })
})
