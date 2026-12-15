import { describe, expect, it, vi } from 'vitest'

import {
  createTalkSession,
  decodeWav,
  type PcmAudio,
  type TalkEvent,
  type TalkRealtimeEvent,
  type TalkRealtimeVoice,
} from '../../src/talk/index.js'

/** A voice driven by the test: it records what the session does and emits what the test says. */
function fakeVoice() {
  const listeners = new Set<(event: TalkRealtimeEvent) => void>()
  const voice = {
    sampleRate: 24_000,
    connect: vi.fn(async () => undefined),
    send: vi.fn<(audio: Uint8Array) => void>(),
    answer: vi.fn(),
    interrupt: vi.fn<(options?: { playedMs?: number }) => void>(),
    on: (listener: (event: TalkRealtimeEvent) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: vi.fn(async () => undefined),
  } satisfies TalkRealtimeVoice
  const emit = (event: TalkRealtimeEvent): void => {
    for (const listener of listeners) listener(event)
  }
  return { voice, emit }
}

const utterance: PcmAudio = { samples: Int16Array.of(0, 300, 600, 900), sampleRate: 16_000 }
const done = (status = 'completed', toolCalls = 0) =>
  ({ type: 'response_done', status, toolCalls }) as const
/** PCM of the given length at 24 kHz. */
const audio = (ms: number) => ({ type: 'audio', audio: new Uint8Array(48 * ms) }) as const

function setup(count = 1) {
  const voices = Array.from({ length: count }, fakeVoice)
  const events: TalkEvent[] = []
  const errors: Error[] = []
  let opened = 0
  let clock = 0
  const session = createTalkSession({
    realtime: () => voices[opened++]!.voice,
    onEvent: (event) => events.push(event),
    onError: (error) => errors.push(error),
    now: () => clock,
  })
  return { session, voices, events, errors, advance: (ms: number) => (clock += ms) }
}

const answered = (voice: TalkRealtimeVoice, times = 1) =>
  vi.waitFor(() => {
    expect(voice.answer).toHaveBeenCalledTimes(times)
  })

describe('createTalkSession with a realtime voice', () => {
  it('sends the utterance at the voice rate and speaks the answer in pieces', async () => {
    const { session, voices, events } = setup()
    const { voice, emit } = voices[0]!

    const outcome = session.hear(utterance)
    await answered(voice)
    const sent = voice.send.mock.calls[0]![0]
    expect([...new Int16Array(sent.buffer)]).toEqual([0, 200, 400, 600, 800, 900])
    emit({ type: 'input_transcript', text: 'what time is it' })
    emit(audio(400))
    emit(audio(100))
    emit({ type: 'transcript', text: 'it is noon' })
    emit(done())

    expect(await outcome).toBe('replied')
    expect(events.map((event) => event.type)).toEqual(['transcript', 'speech', 'reply', 'speech'])
    const [first, second] = events.flatMap((event) => (event.type === 'speech' ? [event] : []))
    expect([first!.continues, second!.continues]).toEqual([undefined, true])
    expect(decodeWav(first!.audio)).toMatchObject({ sampleRate: 24_000 })
    expect(decodeWav(second!.audio).samples).toHaveLength(2400)
  })

  it('waits for the answer that uses the tool results', async () => {
    const { session, voices } = setup()
    const { voice, emit } = voices[0]!
    let outcome: string | undefined
    void session.hear(utterance).then((value) => (outcome = value))
    await answered(voice)

    emit(done('completed', 1))
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(outcome).toBeUndefined()

    emit(done())
    await vi.waitFor(() => {
      expect(outcome).toBe('replied')
    })
  })

  it('stops the answer at what was heard when speech starts over it', async () => {
    const { session, voices, events, advance } = setup()
    const { voice, emit } = voices[0]!
    const outcome = session.hear(utterance)
    await answered(voice)
    emit(audio(1000))
    advance(250)

    session.speechStarted()
    emit(audio(1000))
    emit(done('cancelled'))

    expect(await outcome).toBe('interrupted')
    expect(voice.interrupt).toHaveBeenCalledWith({ playedMs: 250 })
    expect(events.map((event) => event.type)).toEqual(['speech', 'speech_start', 'interrupted'])
  })

  it('cuts an answer that is still playing after it was all generated, and not one that ended', async () => {
    const { session, voices, advance } = setup()
    const { voice, emit } = voices[0]!
    const outcome = session.hear(utterance)
    await answered(voice)
    emit(audio(1000))
    emit(done())
    await outcome

    advance(600)
    session.speechStarted()
    expect(voice.interrupt).toHaveBeenCalledWith({ playedMs: 600 })

    const next = session.hear(utterance)
    await answered(voice, 2)
    emit(audio(1000))
    emit(done())
    await next
    advance(1001)
    session.speechStarted()
    expect(voice.interrupt).toHaveBeenCalledTimes(1)
  })

  it('fails the utterance when the connection drops and opens a new voice for the next one', async () => {
    const { session, voices, events, errors } = setup(2)
    const first = session.hear(utterance)
    await answered(voices[0]!.voice)
    voices[0]!.emit({ type: 'closed', code: 1006, reason: '' })

    expect(await first).toBe('failed')
    expect(errors[0]!.message).toContain('1006')
    expect(events).toEqual([
      { type: 'error', code: 'reply_failed', message: 'The assistant could not answer.' },
    ])

    const second = session.hear(utterance)
    await answered(voices[1]!.voice)
    voices[1]!.emit(done())
    expect(await second).toBe('replied')
  })

  it('fails the utterance when the voice cannot connect, and closes the voice with the session', async () => {
    const { session, voices, errors } = setup(2)
    voices[0]!.voice.connect.mockRejectedValueOnce(new Error('bad key'))
    expect(await session.hear(utterance)).toBe('failed')
    expect(errors[0]!.message).toContain('bad key')

    const pending = session.hear(utterance)
    await answered(voices[1]!.voice)
    session.close()
    expect(await pending).toBe('interrupted')
    expect(voices[1]!.voice.close).toHaveBeenCalledTimes(1)
    expect(await session.hear(utterance)).toBe('ignored')
  })
})
