import { describe, expect, it } from 'vitest'

import type { TurnEvent, TurnOutcome, TurnRunner } from '../src/control-plane/turn.js'
import {
  createTalkBackends,
  readTalkSettings,
  respondWithTurn,
  type TalkSettings,
  WEBCHAT_TALK_PATH,
  createWebchatTalk,
} from '../src/voice/talk.js'
import { createWebchatRoutes } from '../src/webchat/routes.js'
import { WEBCHAT_TALK } from '../web/talk.js'

const TOKEN = 'a'.repeat(40)
const SETTINGS: TalkSettings = {
  apiKey: 'test-key',
  baseUrl: 'https://speech.test/v1',
  transcriptionModel: 'openai/gpt-4o-mini-transcribe',
  speechModel: 'hexgrad/kokoro-82m',
  voice: 'af_heart',
  wakeWords: ['hey loopzero'],
}

/** A runner that streams `deltas` and finishes with `result`, as `createTurnRunner` does. */
function runner(deltas: string[], outcome: TurnOutcome = { ok: true }, result?: string): TurnRunner {
  return async (_message, emit) => {
    for (const content of deltas) emit({ type: 'text_delta', content } as TurnEvent)
    if (result !== undefined) emit({ type: 'done', result, durationMs: 1 } as TurnEvent)
    return outcome
  }
}

describe('readTalkSettings', () => {
  it('is off unless LOOPCLAW_TALK=on', () => {
    expect(readTalkSettings({})).toBeUndefined()
    expect(readTalkSettings({ LOOPCLAW_TALK: 'off', OPENROUTER_API_KEY: 'k' })).toBeUndefined()
  })

  it('takes the OpenRouter key for the default endpoint and splits the wake words', () => {
    expect(
      readTalkSettings({
        LOOPCLAW_TALK: 'on',
        OPENROUTER_API_KEY: 'k',
        LOOPCLAW_TALK_WAKE_WORDS: 'hey loopzero, computer ,',
        LOOPCLAW_TALK_SILENCE_MS: '900',
      }),
    ).toEqual({
      apiKey: 'k',
      baseUrl: 'https://openrouter.ai/api/v1',
      transcriptionModel: 'openai/gpt-4o-mini-transcribe',
      speechModel: 'hexgrad/kokoro-82m',
      voice: 'af_heart',
      wakeWords: ['hey loopzero', 'computer'],
      silenceMs: 900,
    })
  })

  it('refuses a missing key, a bad switch and a bad silence window by variable', () => {
    expect(() => readTalkSettings({ LOOPCLAW_TALK: 'on' })).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_TALK_API_KEY' }),
    )
    expect(() =>
      readTalkSettings({ LOOPCLAW_TALK: 'on', LOOPCLAW_TALK_BASE_URL: 'https://other.test/v1', OPENROUTER_API_KEY: 'k' }),
    ).toThrow(expect.objectContaining({ variable: 'LOOPCLAW_TALK_API_KEY' }))
    expect(() => readTalkSettings({ LOOPCLAW_TALK: 'yes' })).toThrow(expect.objectContaining({ variable: 'LOOPCLAW_TALK' }))
    expect(() => readTalkSettings({ LOOPCLAW_TALK: 'on', OPENROUTER_API_KEY: 'k', LOOPCLAW_TALK_SILENCE_MS: '5' })).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_TALK_SILENCE_MS' }),
    )
  })
})

describe('createTalkBackends', () => {
  it('uploads an utterance as a WAV file to the transcription endpoint, with the wake words as vocabulary', async () => {
    const calls: { url: string; form: FormData }[] = []
    const backends = createTalkBackends(SETTINGS, async (url, init) => {
      calls.push({ url, form: init.body as FormData })
      return Response.json({ text: 'hello there' })
    })
    const text = await backends.transcribe({ samples: Int16Array.of(1, 2), sampleRate: 16_000 }, AbortSignal.timeout(1000))
    expect(text).toBe('hello there')
    expect(calls[0]!.url).toBe('https://speech.test/v1/audio/transcriptions')
    const { form } = calls[0]!
    expect(form.get('model')).toBe('openai/gpt-4o-mini-transcribe')
    expect(form.get('prompt')).toBe('hey loopzero')
    const file = form.get('file') as File
    expect(file.type).toBe('audio/wav')
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 4).toString()).toBe('RIFF')
  })

  it('speaks an answer as mp3 through the speech endpoint', async () => {
    let body: Record<string, unknown> = {}
    const backends = createTalkBackends(SETTINGS, async (_url, init) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
      return new Response(Uint8Array.of(0xff, 0xfb), { headers: { 'content-type': 'audio/mpeg' } })
    })
    const speech = await backends.speak('Paris.', AbortSignal.timeout(1000))
    expect(speech).toEqual({ audio: Uint8Array.of(0xff, 0xfb), mediaType: 'audio/mpeg' })
    expect(body).toEqual({ model: 'hexgrad/kokoro-82m', input: 'Paris.', voice: 'af_heart', response_format: 'mp3' })
  })

  it('rejects with the operation and the status when the provider fails', async () => {
    const backends = createTalkBackends(SETTINGS, async () => new Response('upstream down', { status: 503 }))
    await expect(backends.speak('x', AbortSignal.timeout(1000))).rejects.toThrow(
      'talk speech failed: HTTP 503: upstream down',
    )
  })
})

describe('respondWithTurn', () => {
  it('returns the done result, or the streamed text when the run gives none', async () => {
    const signal = AbortSignal.timeout(1000)
    expect(await respondWithTurn(runner(['Par', 'is'], { ok: true }, 'Paris.'), 'q', signal)).toBe('Paris.')
    expect(await respondWithTurn(runner(['Par', 'is']), 'q', signal)).toBe('Paris')
  })

  it('throws when the turn failed', async () => {
    await expect(
      respondWithTurn(runner([], { ok: false, code: 'turn_failed', reason: 'model 500' }), 'q', AbortSignal.timeout(1000)),
    ).rejects.toThrow('the talk turn ended turn_failed: model 500')
  })
})

describe('the WebChat talk routes', () => {
  const routes = () =>
    createWebchatRoutes({
      token: TOKEN,
      turnFor: () => runner([]),
      assetsDir: new URL('./no-such-dir/', import.meta.url),
      talk: { routes: createWebchatTalk(SETTINGS, () => runner([]), () => undefined), path: WEBCHAT_TALK_PATH },
    })

  it('is where the page looks for it', () => {
    expect(WEBCHAT_TALK).toBe(WEBCHAT_TALK_PATH)
  })

  it('answers the wake words to a request with the token and 401 without it', async () => {
    const allowed = await routes()(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}`, { headers: { authorization: `Bearer ${TOKEN}` } }))
    expect(await allowed.json()).toEqual({ wakeWords: ['hey loopzero'] })
    const refused = await routes()(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}/audio?chat=c1&rate=16000`, { method: 'POST', body: new Uint8Array(4) }))
    expect(refused.status).toBe(401)
  })

  it('serves the capture worklet without the token, as the browser loads it without headers', async () => {
    const response = await routes()(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}/capture-worklet.js`))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
  })
})
