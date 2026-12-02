import { describe, expect, it } from 'vitest'

import { matchWakeWord } from '../../src/talk/index.js'

describe('matchWakeWord', () => {
  it('matches however speech-to-text spells a made-up name, and returns the words after it', () => {
    for (const spoken of [
      'Hey LoopZero, what time is it?',
      'hey loop zero what time is it',
      'Hey Loop-Zero! What time is it',
    ]) {
      expect(matchWakeWord(spoken, ['hey loopzero'])).toEqual({
        wakeWord: 'hey loopzero',
        command: 'what time is it',
      })
    }
  })

  it('matches only at the start and only on a word boundary', () => {
    expect(matchWakeWord('say hey loopzero', ['hey loopzero'])).toBeUndefined()
    expect(matchWakeWord('hey loopzerology rocks', ['hey loopzero'])).toBeUndefined()
    expect(matchWakeWord('Hey LoopZero!', ['hey loopzero'])).toEqual({
      wakeWord: 'hey loopzero',
      command: '',
    })
  })

  it('tries each wake word of the list and ignores blank ones', () => {
    expect(matchWakeWord('computer, lights on', ['', 'openclaw', 'computer'])).toEqual({
      wakeWord: 'computer',
      command: 'lights on',
    })
  })
})
