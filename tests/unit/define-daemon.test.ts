import { describe, expect, it } from 'vitest'

import { defineDaemon } from '../../packages/loopzero/src/server/daemon/define-daemon.js'

describe('defineDaemon', () => {
  it('returns the name and the start function it was given', () => {
    const start = (): void => {}
    expect(defineDaemon('discord-bot', { start })).toEqual({ name: 'discord-bot', start })
  })

  it.each(['', 'Bot', 'bad name', '-bot', 'a'.repeat(65)])('rejects the name %j', (name) => {
    expect(() => defineDaemon(name, { start: () => {} })).toThrow(/invalid name/)
  })

  it('rejects a definition without a start function', () => {
    expect(() => defineDaemon('bot', JSON.parse('{}'))).toThrow(/needs a start function/)
  })
})
