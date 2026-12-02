import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createTalkSession,
  type PcmAudio,
  type TalkEvent,
  type TalkSessionOptions,
} from '../../src/talk/index.js'

/** An utterance whose first sample indexes the transcript the fake transcriber returns. */
const utterance = (index: number): PcmAudio => ({
  samples: Int16Array.of(index),
  sampleRate: 16_000,
})

function setup(overrides: Partial<TalkSessionOptions> = {}, heard: readonly string[] = []) {
  let clock = 0
  const events: TalkEvent[] = []
  const turns: string[] = []
  const session = createTalkSession({
    awakeMs: 1000,
    now: () => clock,
    transcribe: async (audio) => heard[audio.samples[0]!]!,
    respond: async (text) => {
      turns.push(text)
      return `answer to ${text}`
    },
    speak: async (text) => ({ audio: new TextEncoder().encode(text), mediaType: 'audio/wav' }),
    onEvent: (event) => events.push(event),
    ...overrides,
  })
  return { session, events, turns, advance: (ms: number) => (clock += ms) }
}

describe('createTalkSession', () => {
  it('answers consecutive utterances with speech, with no send between turns', async () => {
    const { session, events, turns } = setup({}, ['what is two plus two', 'and times three'])
    expect(await session.hear(utterance(0))).toBe('replied')
    expect(await session.hear(utterance(1))).toBe('replied')
    expect(turns).toEqual(['what is two plus two', 'and times three'])
    expect(events.map((event) => event.type)).toEqual([
      'transcript',
      'reply',
      'speech',
      'transcript',
      'reply',
      'speech',
    ])
  })

  it('ignores speech without the wake word, answers the words after it, stays awake, then sleeps', async () => {
    const { session, events, turns, advance } = setup({ wakeWords: ['Hey LoopZero'] }, [
      'what is the capital of france',
      'hey, loop zero, what is the capital of france',
      'and of germany',
      'and of spain',
    ])
    expect(await session.hear(utterance(0))).toBe('ignored')
    expect(events).toEqual([
      { type: 'transcript', text: 'what is the capital of france', accepted: false },
    ])
    expect(await session.hear(utterance(1))).toBe('replied')
    expect(turns).toEqual(['what is the capital of france'])
    advance(500)
    expect(await session.hear(utterance(2))).toBe('replied')
    advance(5000)
    expect(await session.hear(utterance(3))).toBe('ignored')
    expect(turns).toHaveLength(2)
  })

  it('treats a wake word alone as waking the session without a turn', async () => {
    const { session, turns } = setup({ wakeWords: ['hey loopzero'] }, [
      'Hey LoopZero!',
      'what time is it',
    ])
    expect(await session.hear(utterance(0))).toBe('empty')
    expect(await session.hear(utterance(1))).toBe('replied')
    expect(turns).toEqual(['what time is it'])
  })

  it('abandons the reply in flight when speech starts again (barge-in)', async () => {
    let release: () => void = () => undefined
    let seen: AbortSignal | undefined
    const { session, events } = setup(
      {
        respond: (_text, signal) => {
          seen = signal
          return new Promise((resolve) => {
            release = () => resolve('late answer')
          })
        },
      },
      ['tell me a long story'],
    )
    const outcome = session.hear(utterance(0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    session.speechStarted()
    release()
    expect(await outcome).toBe('interrupted')
    expect(seen?.aborted).toBe(true)
    expect(events.map((event) => event.type)).toEqual(['transcript', 'speech_start', 'interrupted'])
  })

  it('keeps the reply when interruptOnSpeech is false', async () => {
    let release: () => void = () => undefined
    const { session, events } = setup(
      {
        interruptOnSpeech: false,
        respond: () =>
          new Promise((resolve) => {
            release = () => resolve('kept')
          }),
      },
      ['hello'],
    )
    const outcome = session.hear(utterance(0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    session.speechStarted()
    release()
    expect(await outcome).toBe('replied')
    expect(events.map((event) => event.type)).toContain('speech')
  })

  it('reports a failed step as an error event with its code and the cause to onError', async () => {
    const errors: unknown[] = []
    const { session, events } = setup(
      {
        speak: async () => {
          throw new Error('provider said 503')
        },
        onError: (error) => errors.push(error),
      },
      ['hello'],
    )
    expect(await session.hear(utterance(0))).toBe('failed')
    expect(events.at(-1)).toEqual({
      type: 'error',
      code: 'speech_failed',
      message: 'The answer could not be spoken.',
    })
    expect(errors).toHaveLength(1)
    expect((errors[0] as Error).message).toContain('provider said 503')
  })

  describe('the asleep event, which tells an on-device wake gate to stop streaming', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('is sent once when the awake window after a reply runs out', async () => {
      vi.useFakeTimers()
      const { session, events } = setup({ wakeWords: ['hey loopzero'], now: () => Date.now() }, [
        'hey loopzero what time is it',
      ])
      await session.hear(utterance(0))
      await vi.advanceTimersByTimeAsync(999)
      expect(events.filter((event) => event.type === 'asleep')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(5000)
      expect(events.filter((event) => event.type === 'asleep')).toHaveLength(1)
    })

    it('is never sent without wake words, since such a session never sleeps', async () => {
      vi.useFakeTimers()
      const { session, events } = setup({ now: () => Date.now() }, ['what time is it'])
      await session.hear(utterance(0))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(events.some((event) => event.type === 'asleep')).toBe(false)
    })

    it('waits for the utterance being answered, then counts the window from its reply', async () => {
      vi.useFakeTimers()
      let release: () => void = () => undefined
      const { session, events } = setup(
        {
          wakeWords: ['hey loopzero'],
          now: () => Date.now(),
          respond: (text) =>
            new Promise((resolve) => {
              release = () => resolve(`answer to ${text}`)
            }),
        },
        ['hey loopzero what time is it'],
      )
      const outcome = session.hear(utterance(0))
      await vi.advanceTimersByTimeAsync(5000)
      expect(events.some((event) => event.type === 'asleep')).toBe(false)
      release()
      expect(await outcome).toBe('replied')
      await vi.advanceTimersByTimeAsync(999)
      expect(events.some((event) => event.type === 'asleep')).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(events.filter((event) => event.type === 'asleep')).toHaveLength(1)
    })

    it('is not sent after close', async () => {
      vi.useFakeTimers()
      const { session, events } = setup({ wakeWords: ['hey loopzero'], now: () => Date.now() }, [
        'hey loopzero what time is it',
      ])
      await session.hear(utterance(0))
      session.close()
      await vi.advanceTimersByTimeAsync(5000)
      expect(events.some((event) => event.type === 'asleep')).toBe(false)
    })
  })
})
