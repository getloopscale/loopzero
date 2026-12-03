import type { MessageEvent } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  createSenderNames,
  SenderNamesError,
  senderNamesHook,
} from '../../src/chat-commands/index.js'

const from = (
  senderId: string,
  sender: { readonly displayName?: string; readonly username?: string },
): MessageEvent =>
  ({
    id: 'm',
    platform: 'telegram',
    sender: { id: senderId, ...sender },
    channel: { id: 'c', type: 'dm' },
    text: 'hi',
    receivedAt: 0,
  }) as unknown as MessageEvent

describe('createSenderNames', () => {
  it('knows a sender by the display name they last wrote with', () => {
    const names = createSenderNames()

    names.record(from('42', { displayName: 'Ada' }))
    names.record(from('42', { displayName: 'Ada Lovelace' }))

    expect(names.nameOf('telegram', '42')).toBe('Ada Lovelace')
    expect(names.nameOf('slack', '42')).toBeUndefined()
  })

  it('falls back to the username, written with an @', () => {
    const names = createSenderNames()

    names.record(from('7', { username: 'grace' }))

    expect(names.nameOf('telegram', '7')).toBe('@grace')
  })

  it('records nothing for a sender with no name', () => {
    const names = createSenderNames()

    names.record(from('9', { displayName: '  ' }))

    expect(names.size).toBe(0)
  })

  it('cuts a long name and folds its whitespace onto one line', () => {
    const names = createSenderNames()

    names.record(from('1', { displayName: `a\nb ${'x'.repeat(100)}` }))

    expect(names.nameOf('telegram', '1')).toHaveLength(64)
    expect(names.nameOf('telegram', '1')?.startsWith('a b x')).toBe(true)
  })

  it('never remembers more than maxSenders, forgetting the one heard from longest ago', () => {
    const names = createSenderNames({ maxSenders: 2 })

    names.record(from('1', { displayName: 'One' }))
    names.record(from('2', { displayName: 'Two' }))
    names.record(from('1', { displayName: 'One again' }))
    names.record(from('3', { displayName: 'Three' }))

    expect(names.size).toBe(2)
    expect(names.nameOf('telegram', '2')).toBeUndefined()
    expect(names.nameOf('telegram', '1')).toBe('One again')
  })

  it('refuses a bound that is not a positive integer', () => {
    expect(() => createSenderNames({ maxSenders: 0 })).toThrow(SenderNamesError)
  })
})

describe('senderNamesHook', () => {
  it('records the sender and lets the message go on', async () => {
    const names = createSenderNames()
    const hook = senderNamesHook(names)

    const decision = await hook.pre_inbound!({ event: from('5', { displayName: 'Eve' }) } as never)

    expect(decision).toBeUndefined()
    expect(names.nameOf('telegram', '5')).toBe('Eve')
  })
})
