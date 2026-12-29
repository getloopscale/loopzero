import type { UIMessage } from 'loopzero/client'
import { expect, it } from 'vitest'

import { doingIn, spokenOf } from './live'

const reply = (...parts: UIMessage['parts']): UIMessage => ({ id: '1', role: 'assistant', parts })
const fetching = (state: string) => ({
  type: 'dynamic-tool',
  toolName: 'web_fetch',
  toolCallId: 'a',
  state,
  input: { url: 'https://news.ycombinator.com/news' },
})

it('says what a running tool does, and stops when it ends', () => {
  expect(doingIn(reply(fetching('input-available')))).toBe('Reading news.ycombinator.com')
  expect(doingIn(reply(fetching('output-available')))).toBeUndefined()
  expect(doingIn(undefined)).toBeUndefined()
})

it('keeps the raw data of a tool, and what the model thinks, off the conversation', () => {
  const thought = { type: 'reasoning', text: 'The owner wants news.' }
  const text = { type: 'text', text: 'Three stories today.' }
  expect(spokenOf(reply(thought, fetching('output-available'), text)).parts).toEqual([text])
})
