import { describe, expect, it } from 'vitest'

import { TRUSTED_IDENTITY_HEADER } from '../src/control-plane/trusted-proxy.js'
import { createDictationTranscriber, createLiveDictation, readDictationSettings } from '../src/voice/dictation.js'
import { createWebchatRoutes } from '../src/webchat/routes.js'
import { WEBCHAT_TOKEN } from './support/webchat-page.js'

/**
 * Dictation into the WebChat composer (getloopscale/loopzero#76): the browser records, the server
 * transcribes, the text goes back to the page and is not sent. On 2026-12-10, with loopclaw 0.5.4,
 * the only speech input was talk mode, off by default, which sends what was said as a turn.
 */

describe('readDictationSettings', () => {
  it('turns dictation on with the OpenRouter key alone', () => {
    const settings = readDictationSettings({ OPENROUTER_API_KEY: 'sk-or-test' })

    expect(settings).toEqual({
      apiKey: 'sk-or-test',
      baseUrl: 'https://openrouter.ai/api/v1',
      transcriptionModel: 'openai/gpt-4o-mini-transcribe',
    })
  })

  it('follows the talk settings for the endpoint, key and model', () => {
    const settings = readDictationSettings({
      LOOPCLAW_TALK_BASE_URL: 'https://speech.example/v1/',
      LOOPCLAW_TALK_API_KEY: 'k',
      LOOPCLAW_TALK_TRANSCRIPTION_MODEL: 'whisper-1',
    })

    expect(settings).toEqual({ apiKey: 'k', baseUrl: 'https://speech.example/v1', transcriptionModel: 'whisper-1' })
  })

  it('is off with LOOPCLAW_DICTATION=off', () => {
    expect(readDictationSettings({ OPENROUTER_API_KEY: 'k', LOOPCLAW_DICTATION: 'off' })).toBeUndefined()
  })

  it('is off when no key reaches the speech endpoint', () => {
    expect(
      readDictationSettings({ LOOPCLAW_TALK_BASE_URL: 'https://speech.example/v1', OPENROUTER_API_KEY: 'k' }),
    ).toBeUndefined()
  })

  it('refuses a value other than on or off', () => {
    expect(() => readDictationSettings({ OPENROUTER_API_KEY: 'k', LOOPCLAW_DICTATION: 'yes' })).toThrow(
      'LOOPCLAW_DICTATION must be "on" or "off"',
    )
  })
})

describe('createDictationTranscriber', () => {
  it('posts the recording as a file with its media type and returns the text', async () => {
    const seen: { url: string; form: FormData; authorization: string | null }[] = []
    const transcribe = createDictationTranscriber(
      { apiKey: 'k', baseUrl: 'https://speech.example/v1', transcriptionModel: 'whisper-1' },
      async (url, init) => {
        seen.push({ url, form: init.body as FormData, authorization: new Headers(init.headers).get('authorization') })
        return Response.json({ text: 'olá mundo' })
      },
    )

    const text = await transcribe(new Uint8Array([1, 2, 3]), 'audio/webm;codecs=opus', AbortSignal.timeout(1000))

    expect(text).toBe('olá mundo')
    expect(seen[0]?.url).toBe('https://speech.example/v1/audio/transcriptions')
    expect(seen[0]?.authorization).toBe('Bearer k')
    expect(seen[0]?.form.get('model')).toBe('whisper-1')
    const file = seen[0]?.form.get('file') as File
    expect(file.name).toBe('dictation.webm')
    expect(file.type).toBe('audio/webm')
  })

  it('fails with the provider status when the endpoint refuses', async () => {
    const transcribe = createDictationTranscriber(
      { apiKey: 'k', baseUrl: 'https://speech.example/v1', transcriptionModel: 'whisper-1' },
      async () => new Response('bad key', { status: 401 }),
    )

    await expect(transcribe(new Uint8Array([1]), 'audio/webm', AbortSignal.timeout(1000))).rejects.toThrow(
      'talk transcription failed: HTTP 401',
    )
  })
})

describe('createLiveDictation', () => {
  it('uses the key the environment holds at each recording, so a reloaded key applies', async () => {
    const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: 'old' }
    const keys: (string | null)[] = []
    const live = createLiveDictation(env, async (_url, init) => {
      keys.push(new Headers(init.headers).get('authorization'))
      return Response.json({ text: 'ok' })
    })
    env.OPENROUTER_API_KEY = 'new'

    await live.dictate(new Uint8Array([1]), 'audio/webm', AbortSignal.timeout(1000))

    expect(keys).toEqual(['Bearer new'])
  })

  it('says how to turn dictation on when no key is left', async () => {
    const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: 'k' }
    const live = createLiveDictation(env)
    env.OPENROUTER_API_KEY = undefined

    expect(live.enabled()).toBe(false)
    await expect(live.dictate(new Uint8Array([1]), 'audio/webm', AbortSignal.timeout(1000))).rejects.toThrow(
      'dictation is off',
    )
  })

  it('fails at start on a bad LOOPCLAW_DICTATION', () => {
    expect(() => createLiveDictation({ LOOPCLAW_DICTATION: 'maybe' })).toThrow('LOOPCLAW_DICTATION must be')
  })
})

describe('POST /webchat/dictation', () => {
  const routes = (dictate: (audio: Uint8Array, type: string) => Promise<string>) =>
    createWebchatRoutes({
      token: WEBCHAT_TOKEN,
      assetsDir: '/unused',
      turnFor: () => () => Promise.resolve({ ok: true }),
      dictate,
    })
  const post = (body: BodyInit | null, type = 'audio/webm', authorization = `Bearer ${WEBCHAT_TOKEN}`) =>
    new Request('http://127.0.0.1/webchat/dictation', {
      method: 'POST',
      headers: { authorization, 'content-type': type },
      body,
    })

  it('answers the transcript of the recording', async () => {
    const heard: { size: number; type: string }[] = []

    const response = await routes(async (audio, type) => {
      heard.push({ size: audio.byteLength, type })
      return 'escreva um poema'
    })(post(new Uint8Array([1, 2, 3, 4])))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: 'escreva um poema' })
    expect(heard).toEqual([{ size: 4, type: 'audio/webm' }])
  })

  it('refuses a visitor signed in through the trusted proxy: only the owner dictates', async () => {
    const heard: number[] = []
    const visitorRoutes = createWebchatRoutes({
      token: WEBCHAT_TOKEN,
      assetsDir: '/unused',
      turnFor: () => () => Promise.resolve({ ok: true }),
      trustedProxy: true,
      dictate: async (audio) => {
        heard.push(audio.byteLength)
        return 'x'
      },
    })
    const request = post(new Uint8Array([1]), 'audio/webm', '')
    request.headers.set(TRUSTED_IDENTITY_HEADER, 'visitor@example.com')

    const response = await visitorRoutes(request)

    expect(response.status).toBe(403)
    expect(heard).toEqual([])
  })

  it('refuses a caller without the WebChat token', async () => {
    const response = await routes(async () => 'x')(post(new Uint8Array([1]), 'audio/webm', 'Bearer nope'))

    expect(response.status).toBe(401)
  })

  it.each([
    ['an empty recording', new Uint8Array([]), 'audio/webm'],
    ['a body that is not audio', new Uint8Array([1]), 'text/plain'],
  ])('answers 400 to %s', async (_name, body, type) => {
    const response = await routes(async () => 'x')(post(body, type))

    expect(response.status).toBe(400)
  })

  it('answers 502 with the provider failure when the transcription fails', async () => {
    const response = await routes(async () => {
      throw new Error('talk transcription failed: HTTP 401: bad key')
    })(post(new Uint8Array([1])))

    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'talk transcription failed: HTTP 401: bad key' })
  })

  it('is not served when dictation is off', async () => {
    const response = await createWebchatRoutes({
      token: WEBCHAT_TOKEN,
      assetsDir: '/unused',
      turnFor: () => () => Promise.resolve({ ok: true }),
    })(post(new Uint8Array([1])))

    expect(response.status).toBe(404)
  })
})
