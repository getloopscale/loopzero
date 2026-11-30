import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'loopzero/client'

import {
  MAX_CONVERSATIONS,
  STORAGE_KEY,
  loadConversations,
  messageText,
  removeConversation,
  saveConversations,
  titleFor,
  upsertConversation,
  type Conversation,
} from './conversations'

function user(text: string): UIMessage {
  return { id: `u-${text}`, role: 'user', parts: [{ type: 'text', text }] }
}

function assistant(text: string): UIMessage {
  return { id: `a-${text}`, role: 'assistant', parts: [{ type: 'text', text }] }
}

/** A storage that keeps one value in memory, like `localStorage` does per key. */
function memoryStorage(initial: string | null = null) {
  let value = initial
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next
    },
  }
}

describe('titleFor', () => {
  it('is the first thing the user asked', () => {
    expect(titleFor([user('Plan my week'), assistant('Sure')])).toBe('Plan my week')
  })

  it('cuts a long question at a word and marks the cut', () => {
    const title = titleFor([
      user('Write a short and kind reply to a customer whose order arrived late'),
    ])
    expect(title).toBe('Write a short and kind reply to a customer…')
  })

  it('collapses line breaks, so a pasted paragraph is one line in the list', () => {
    expect(titleFor([user('first line\n\nsecond line')])).toBe('first line second line')
  })

  it('falls back to "New chat" when the user has said nothing yet', () => {
    expect(titleFor([])).toBe('New chat')
  })
})

describe('messageText', () => {
  it('joins the text parts and leaves tool calls out', () => {
    const message: UIMessage = {
      id: 'a-1',
      role: 'assistant',
      parts: [
        { type: 'tool-weather', toolCallId: 't1', state: 'output-available' },
        { type: 'text', text: 'It is sunny.' },
      ],
    }
    expect(messageText(message)).toBe('It is sunny.')
  })
})

describe('upsertConversation', () => {
  it('puts a new conversation first', () => {
    const list = upsertConversation([], 'a', [user('one')], 1)
    const next = upsertConversation(list, 'b', [user('two')], 2)
    expect(next.map((conversation) => conversation.id)).toEqual(['b', 'a'])
  })

  it('replaces a conversation that continued and moves it to the top', () => {
    const list = upsertConversation(
      upsertConversation([], 'a', [user('one')], 1),
      'b',
      [user('two')],
      2,
    )
    const next = upsertConversation(list, 'a', [user('one'), assistant('reply')], 3)
    expect(next.map((conversation) => conversation.id)).toEqual(['a', 'b'])
    expect(next[0].thread).toHaveLength(2)
    expect(next[0].updatedAt).toBe(3)
  })

  it('drops the oldest past the maximum', () => {
    let list: Conversation[] = []
    for (let index = 0; index <= MAX_CONVERSATIONS; index += 1) {
      list = upsertConversation(list, `c-${index}`, [user(`message ${index}`)], index)
    }
    expect(list).toHaveLength(MAX_CONVERSATIONS)
    expect(list.some((conversation) => conversation.id === 'c-0')).toBe(false)
  })
})

describe('removeConversation', () => {
  it('removes only the one asked for', () => {
    const list = upsertConversation(
      upsertConversation([], 'a', [user('one')], 1),
      'b',
      [user('two')],
      2,
    )
    expect(removeConversation(list, 'a').map((conversation) => conversation.id)).toEqual(['b'])
  })
})

describe('loadConversations and saveConversations', () => {
  it('reads back what was written', () => {
    const storage = memoryStorage()
    const list = upsertConversation([], 'a', [user('one')], 1)
    expect(saveConversations(storage, list)).toBe(true)
    expect(loadConversations(storage)).toEqual(list)
  })

  it('reads an empty list when nothing was stored', () => {
    expect(loadConversations(memoryStorage())).toEqual([])
  })

  it('reads an empty list when the stored value is not JSON', () => {
    expect(loadConversations(memoryStorage('{not json'))).toEqual([])
  })

  it('skips entries that are not conversations', () => {
    const good = upsertConversation([], 'a', [user('one')], 1)[0]
    const stored = JSON.stringify([good, { id: 7 }, 'text', null])
    expect(loadConversations(memoryStorage(stored))).toEqual([good])
  })

  it('reads an empty list when the browser blocks storage', () => {
    const blocked = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError')
      },
    }
    expect(loadConversations(blocked)).toEqual([])
  })

  it('reports false when the browser refuses the write', () => {
    const full = {
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError')
      },
    }
    expect(saveConversations(full, [])).toBe(false)
  })

  it('does not hide an error that is not about storage', () => {
    const broken = {
      getItem: () => {
        throw new TypeError('not a storage')
      },
    }
    expect(() => loadConversations(broken)).toThrow(TypeError)
  })

  it('stores under one key', () => {
    const keys: string[] = []
    saveConversations({ setItem: (key) => void keys.push(key) }, [])
    expect(keys).toEqual([STORAGE_KEY])
  })
})
