import { describe, expect, it } from 'vitest'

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
})
