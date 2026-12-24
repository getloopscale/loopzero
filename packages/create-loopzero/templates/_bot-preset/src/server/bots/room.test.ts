import { describe, expect, it } from 'vitest'

import { STARTERS } from '../../shared/ready-made.js'
import { calledIn, unreadBy } from './room.js'
import type { Bot } from './team.js'

const bots: Bot[] = STARTERS.map(({ id, profile }) => ({
  handle: id,
  sessionId: id,
  readAt: '',
  profile: { ...profile, enabled: id !== 'gauge' },
}))
const called = (text: string) => calledIn(text, bots).map((one) => one.handle)

describe('the team room', () => {
  it('calls every bot that is on, or only the ones it names', () => {
    expect(called('What should we launch?')).toEqual(['quill', 'scout'])
    expect(called('@Scout what is new?')).toEqual(['scout'])
  })

  it('hands a bot only what was said after its last words', () => {
    const said = (id: string, text: string, handle?: string) => ({
      id,
      text,
      at: '',
      ...(handle === undefined ? {} : { handle }),
    })
    const entries = [
      said('1', 'Old question'),
      said('2', 'Old answer', 'quill'),
      said('3', 'New question'),
      said('4', 'Three launches', 'scout'),
    ]
    expect(unreadBy('quill', entries, (handle) => handle)).toBe(
      'Owner: New question\n\nscout: Three launches',
    )
  })
})
