import { createTalkRoutes, type WakeAssets } from 'loopzero-host/talk'
import type { OpenAiRealtimeVoiceOptions } from 'loopzero-sdk-tools/voice'
import { describe, expect, it, vi } from 'vitest'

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
  wakeDetection: 'server',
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
      wakeDetection: 'device',
      silenceMs: 900,
    })
  })

  it('detects the wake word on the device unless LOOPCLAW_TALK_WAKE_DETECTION=server', () => {
    const base = { LOOPCLAW_TALK: 'on', OPENROUTER_API_KEY: 'k', LOOPCLAW_TALK_WAKE_WORDS: 'hey loopzero' }
    expect(readTalkSettings(base)?.wakeDetection).toBe('device')
    expect(readTalkSettings({ ...base, LOOPCLAW_TALK_WAKE_DETECTION: 'server' })?.wakeDetection).toBe('server')
    expect(
      readTalkSettings({
        ...base,
        LOOPCLAW_TALK_WAKE_ENGINE_DIR: '/opt/wake/engine',
        LOOPCLAW_TALK_WAKE_MODEL_DIR: '/opt/wake/model',
      }),
    ).toMatchObject({ wakeEngineDir: '/opt/wake/engine', wakeModelDir: '/opt/wake/model' })
    expect(() => readTalkSettings({ ...base, LOOPCLAW_TALK_WAKE_DETECTION: 'cloud' })).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_TALK_WAKE_DETECTION' }),
    )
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

describe('a realtime voice', () => {
  const ON = { LOOPCLAW_TALK: 'on', LOOPCLAW_TALK_REALTIME_MODEL: 'gpt-realtime-2.1' }

  it('needs its own key or the OpenAI one, and no key for the speech endpoints', () => {
    expect(readTalkSettings({ ...ON, OPENAI_API_KEY: 'o' })?.realtime).toEqual({ model: 'gpt-realtime-2.1', apiKey: 'o' })
    expect(
      readTalkSettings({ ...ON, OPENAI_API_KEY: 'o', LOOPCLAW_TALK_REALTIME_API_KEY: 'r', LOOPCLAW_TALK_REALTIME_VOICE: 'marin' })?.realtime,
    ).toEqual({ model: 'gpt-realtime-2.1', apiKey: 'r', voice: 'marin' })
    expect(() => readTalkSettings({ ...ON, OPENROUTER_API_KEY: 'k' })).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_TALK_REALTIME_API_KEY' }),
    )
  })

  it('is refused with wake words, which it would ignore', () => {
    expect(() => readTalkSettings({ ...ON, OPENAI_API_KEY: 'o', LOOPCLAW_TALK_WAKE_WORDS: 'computer' })).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_TALK_REALTIME_MODEL' }),
    )
  })

  it('hears the WebChat audio and reaches the chat only through a turn of its agent', async () => {
    const listeners = new Set<(event: { readonly type: string }) => void>()
    const heard: number[] = []
    const asked: string[] = []
    let options: OpenAiRealtimeVoiceOptions | undefined
    const routes = createWebchatTalk(
      { ...SETTINGS, wakeWords: [], silenceMs: 200, realtime: { model: 'gpt-realtime-2.1', apiKey: 'o' } },
      () => async (message, emit) => {
        asked.push(message)
        emit({ type: 'text_delta', content: 'Nothing today.' } as TurnEvent)
        return { ok: true }
      },
      () => undefined,
      undefined,
      (given) => {
        options = given
        return {
          sampleRate: 24_000,
          connect: async () => undefined,
          send: (audio) => heard.push(audio.byteLength),
          answer: () => undefined,
          interrupt: () => undefined,
          on: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          close: async () => undefined,
        }
      },
    )
    const speech = Int16Array.from({ length: 16_000 }, (_, i) => Math.round(Math.sin(i / 8) * 12_000))
    const post = (samples: Int16Array) =>
      routes.handle(
        new Request(`http://localhost${WEBCHAT_TALK_PATH}/audio?chat=c1&rate=16000`, { method: 'POST', body: samples.buffer as ArrayBuffer }),
      )
    // Quiet first: speech is what rises above the noise of the room.
    await post(new Int16Array(16_000))
    expect((await post(speech))?.status).toBe(204)
    await post(new Int16Array(16_000))
    await vi.waitFor(() => {
      expect(heard.length).toBeGreaterThan(0)
    })
    expect(options).toMatchObject({ model: 'gpt-realtime-2.1', turnDetection: 'manual' })
    expect(options?.tools?.map((tool) => tool.name)).toEqual(['ask_loopclaw'])
    expect(await options!.tools![0]!.handler({ request: 'What is on today?' })).toBe('Nothing today.')
    expect(asked).toEqual(['What is on today?'])
    routes.close()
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

describe('createWebchatTalk with on-device wake detection', () => {
  it('fails at start when the wake engine is missing, naming the build command and the opt-out', () => {
    const settings: TalkSettings = {
      ...SETTINGS,
      wakeDetection: 'device',
      wakeEngineDir: '/nonexistent/loopclaw-wake-engine',
      wakeModelDir: '/nonexistent/loopclaw-wake-model',
    }
    let error: unknown
    try {
      createWebchatTalk(settings, () => runner([]), () => undefined)
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({ variable: 'LOOPCLAW_TALK_WAKE_DETECTION' })
    expect(String((error as Error).message)).toContain('loopzero-talk-wake build-engine')
    expect(String((error as Error).message)).toContain('LOOPCLAW_TALK_WAKE_DETECTION=server')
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

  it('serves the wake worker and its pinned files without the token, as a worker fetches them without headers', async () => {
    const wake: WakeAssets = {
      files: new Map([['tokens.txt', { bytes: new TextEncoder().encode('<blk> 0'), contentType: 'text/plain' }]]),
      description: {
        worker: 'wake/worker.js',
        engine: { script: 'wake/e.js', api: 'wake/a.js', wasm: { path: 'wake/e.wasm', integrity: 'sha256-A' } },
        model: {
          encoder: { path: 'wake/enc.onnx', integrity: 'sha256-B' },
          decoder: { path: 'wake/dec.onnx', integrity: 'sha256-C' },
          joiner: { path: 'wake/join.onnx', integrity: 'sha256-D' },
          tokens: { path: 'wake/tokens.txt', integrity: 'sha256-E' },
        },
        keywords: '▁HE Y @wake0',
        labels: ['hey'],
        sampleRate: 16_000,
      },
    }
    const handler = createWebchatRoutes({
      token: TOKEN,
      turnFor: () => runner([]),
      assetsDir: new URL('./no-such-dir/', import.meta.url),
      talk: {
        routes: createTalkRoutes({
          basePath: WEBCHAT_TALK_PATH,
          wake,
          sessionFor: () => {
            throw new Error('unused')
          },
        }),
        path: WEBCHAT_TALK_PATH,
      },
    })
    expect((await handler(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}/wake/worker.js`))).status).toBe(200)
    expect((await handler(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}/wake/tokens.txt`))).status).toBe(200)
    // The description, which names the wake words, still needs the token.
    expect((await handler(new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}`))).status).toBe(401)
    const posted = await handler(
      new Request(`http://127.0.0.1${WEBCHAT_TALK_PATH}/wake/tokens.txt`, { method: 'POST', body: 'x' }),
    )
    expect(posted.status).toBe(401)
  })
})
