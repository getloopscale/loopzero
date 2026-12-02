import { afterEach, describe, expect, it } from 'vitest'

import {
  createTalkRoutes,
  type TalkRoutes,
  type TalkWireEvent,
  type WakeAssets,
} from '../../src/talk/index.js'

const RATE = 16_000
const BASE = 'http://chat.test/talk'

const pcm = (samples: Int16Array): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  samples.forEach((sample, i) => view.setInt16(i * 2, sample, true))
  return bytes
}
const silence = (ms: number): Int16Array => new Int16Array((RATE * ms) / 1000)
const tone = (ms: number): Int16Array =>
  Int16Array.from({ length: (RATE * ms) / 1000 }, (_, i) =>
    Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / RATE)),
  )

const postAudio = (routes: TalkRoutes, samples: Int16Array, chat = 'chat-1', rate = RATE) =>
  routes.handle(
    new Request(`${BASE}/audio?chat=${chat}&rate=${rate}`, { method: 'POST', body: pcm(samples) }),
  )

/** Reads `count` events from the stream, then cancels it. */
async function readEvents(response: Response, count: number): Promise<TalkWireEvent[]> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const events: TalkWireEvent[] = []
  let buffered = ''
  while (events.length < count) {
    const { done, value } = await reader.read()
    if (done) break
    buffered += value
    const blocks = buffered.split('\n\n')
    buffered = blocks.pop() ?? ''
    for (const block of blocks) {
      if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)) as TalkWireEvent)
    }
  }
  await reader.cancel()
  return events
}

let routes: TalkRoutes | undefined
afterEach(() => routes?.close())

describe('createTalkRoutes', () => {
  it('turns posted PCM into a transcript, a reply and base64 speech on the event stream', async () => {
    const heard: number[] = []
    routes = createTalkRoutes({
      basePath: '/talk',
      sessionFor: (chatId) => ({
        transcribe: async (utterance) => {
          heard.push(utterance.sampleRate)
          return `hello from ${chatId}`
        },
        respond: async (text) => `you said ${text}`,
        speak: async () => ({ audio: Uint8Array.of(1, 2, 3), mediaType: 'audio/wav' }),
      }),
    })
    const stream = await routes.handle(new Request(`${BASE}/events?chat=chat-1`))
    expect(stream?.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    for (const chunk of [silence(300), tone(600), silence(900)]) {
      expect((await postAudio(routes, chunk))?.status).toBe(204)
    }
    const events = await readEvents(stream!, 4)
    expect(events).toEqual([
      { type: 'speech_start' },
      { type: 'transcript', text: 'hello from chat-1', accepted: true },
      { type: 'reply', text: 'you said hello from chat-1' },
      { type: 'speech', audio: 'AQID', mediaType: 'audio/wav' },
    ])
    expect(heard).toEqual([RATE])
  })

  it('keeps the events said before a listener connects and replays them to it', async () => {
    routes = createTalkRoutes({
      basePath: '/talk',
      sessionFor: () => ({
        transcribe: async () => 'hi',
        respond: async () => 'hello',
        speak: async () => ({ audio: Uint8Array.of(9), mediaType: 'audio/mpeg' }),
      }),
    })
    await postAudio(routes, silence(300))
    await postAudio(routes, tone(600))
    await routes.handle(new Request(`${BASE}/end?chat=chat-1`, { method: 'POST' }))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const stream = await routes.handle(new Request(`${BASE}/events?chat=chat-1`))
    expect((await readEvents(stream!, 4)).map((event) => event.type)).toEqual([
      'speech_start',
      'transcript',
      'reply',
      'speech',
    ])
  })

  it('refuses a bad rate, an odd byte count, an oversized chunk and a bad chat id', async () => {
    routes = createTalkRoutes({
      basePath: '/talk',
      maxChunkBytes: 100,
      sessionFor: () => ({
        transcribe: async () => '',
        respond: async () => '',
        speak: async () => ({ audio: new Uint8Array(), mediaType: 'audio/wav' }),
      }),
    })
    expect((await postAudio(routes, silence(1), 'chat-1', 100))?.status).toBe(400)
    const odd = await routes.handle(
      new Request(`${BASE}/audio?chat=c&rate=${RATE}`, {
        method: 'POST',
        body: Uint8Array.of(1, 2, 3),
      }),
    )
    expect(odd?.status).toBe(400)
    expect((await postAudio(routes, silence(10)))?.status).toBe(413)
    const badChat = await routes.handle(new Request(`${BASE}/events?chat=../etc`))
    expect(badChat?.status).toBe(400)
  })

  it('answers its describe JSON at the base path and leaves other paths alone', async () => {
    routes = createTalkRoutes({
      basePath: '/talk',
      describe: () => ({ wakeWords: ['hey loopzero'] }),
      sessionFor: () => {
        throw new Error('no session is built for a describe call')
      },
    })
    const described = await routes.handle(new Request(BASE))
    expect(await described?.json()).toEqual({ wakeWords: ['hey loopzero'] })
    expect(await routes.handle(new Request('http://chat.test/other'))).toBeUndefined()
    expect(await routes.handle(new Request('http://chat.test/talkative'))).toBeUndefined()
  })

  it('serves the capture worklet from its own origin, registering the processor the client names', async () => {
    routes = createTalkRoutes({
      basePath: '/talk',
      sessionFor: () => {
        throw new Error('no session is built for the worklet')
      },
    })
    const worklet = await routes.handle(new Request(`${BASE}/capture-worklet.js`))
    expect(worklet?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(await worklet?.text()).toContain("registerProcessor('loopzero-talk-capture'")
  })

  describe('on-device wake detection', () => {
    /** Assets shaped as `loadWakeAssets` returns them, with tiny stand-in bytes. */
    const WAKE: WakeAssets = {
      files: new Map([
        ['engine.wasm', { bytes: Uint8Array.of(0, 97, 115, 109), contentType: 'application/wasm' }],
        ['tokens.txt', { bytes: new TextEncoder().encode('<blk> 0'), contentType: 'text/plain' }],
      ]),
      description: {
        worker: 'wake/worker.js',
        engine: {
          script: 'wake/engine.js',
          api: 'wake/api.js',
          wasm: { path: 'wake/engine.wasm', integrity: 'sha256-AAAA' },
        },
        model: {
          encoder: { path: 'wake/encoder.onnx', integrity: 'sha256-BBBB' },
          decoder: { path: 'wake/decoder.onnx', integrity: 'sha256-CCCC' },
          joiner: { path: 'wake/joiner.onnx', integrity: 'sha256-DDDD' },
          tokens: { path: 'wake/tokens.txt', integrity: 'sha256-EEEE' },
        },
        keywords: '▁HE Y @wake0',
        labels: ['hey'],
        sampleRate: 16_000,
      },
    }
    const wakeRoutes = (): TalkRoutes =>
      createTalkRoutes({
        basePath: '/talk',
        wake: WAKE,
        describe: () => ({ wakeWords: ['hey'] }),
        sessionFor: () => {
          throw new Error('no session is built for a wake asset')
        },
      })

    it('publishes the wake description beside the describe JSON', async () => {
      routes = wakeRoutes()
      const described = await routes.handle(new Request(BASE))
      expect(await described?.json()).toEqual({ wakeWords: ['hey'], wake: WAKE.description })
    })

    it('serves the worker under a policy of its own that allows WebAssembly and nothing remote', async () => {
      routes = wakeRoutes()
      const worker = await routes.handle(new Request(`${BASE}/wake/worker.js`))
      expect(worker?.status).toBe(200)
      expect(worker?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
      expect(worker?.headers.get('content-security-policy')).toBe(
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
      )
      expect(await worker?.text()).toContain('createKws(')
    })

    it('serves each pinned file by name as immutable, and nothing else', async () => {
      routes = wakeRoutes()
      const wasm = await routes.handle(new Request(`${BASE}/wake/engine.wasm`))
      expect(wasm?.headers.get('content-type')).toBe('application/wasm')
      expect(wasm?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
      expect(new Uint8Array(await wasm!.arrayBuffer())).toEqual(Uint8Array.of(0, 97, 115, 109))
      expect((await routes.handle(new Request(`${BASE}/wake/../package.json`)))?.status).toBe(404)
      expect((await routes.handle(new Request(`${BASE}/wake/bpe.model`)))?.status).toBe(404)
      const post = await routes.handle(new Request(`${BASE}/wake/engine.wasm`, { method: 'POST' }))
      expect(post?.status).toBe(405)
    })

    it('answers 404 under wake/ when on-device detection is off', async () => {
      routes = createTalkRoutes({
        basePath: '/talk',
        sessionFor: () => {
          throw new Error('unused')
        },
      })
      expect((await routes.handle(new Request(`${BASE}/wake/worker.js`)))?.status).toBe(404)
    })
  })
})
