import { afterEach, describe, expect, it } from 'vitest'

import type { TalkWakeDescription } from '../../src/talk/wake-assets.js'
import { TalkCaptureError } from '../../src/talk-capture/index.js'
import { startKeywordWakeDetector } from '../../src/talk-wake/index.js'

const WAKE: TalkWakeDescription = {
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
  keywords: '▁HE Y @wake0\n▁O K @wake1',
  labels: ['hey', 'ok'],
  sampleRate: 16_000,
}

/** The workers the detector created, in order. */
const createdWorkers: FakeWorker[] = []

/** The part of the DOM `Worker` the detector uses, recorded, with a way to answer as the worker. */
class FakeWorker implements Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'> {
  readonly posted: unknown[] = []
  terminated = false
  onmessage: Worker['onmessage'] = null
  onerror: Worker['onerror'] = null
  constructor(readonly url: string | URL) {
    createdWorkers.push(this)
  }
  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  terminate(): void {
    this.terminated = true
  }
  answer(data: unknown): void {
    this.onmessage?.call(this as unknown as Worker, new MessageEvent('message', { data }))
  }
}

const realWorker = globalThis.Worker
afterEach(() => {
  globalThis.Worker = realWorker
  createdWorkers.length = 0
})

async function started() {
  globalThis.Worker = FakeWorker as unknown as typeof Worker
  const pending = startKeywordWakeDetector({ basePath: '/webchat/talk', wake: WAKE })
  const worker = createdWorkers.at(-1)!
  worker.answer({ type: 'ready' })
  return { detector: await pending, worker }
}

describe('startKeywordWakeDetector', () => {
  it('starts the worker from the routes with the description and the base path', async () => {
    const { worker } = await started()
    expect(String(worker.url)).toBe('/webchat/talk/wake/worker.js')
    expect(worker.posted[0]).toEqual({ type: 'start', base: '/webchat/talk', wake: WAKE })
  })

  it('reports a detection as the wake word its label stands for', async () => {
    const { detector, worker } = await started()
    const heard: string[] = []
    detector.listen((wakeWord) => heard.push(wakeWord))
    worker.answer({ type: 'detected', label: 'wake1' })
    expect(heard).toEqual(['ok'])
  })

  it('posts audio with its rate, resets on request and terminates the worker on close', async () => {
    const { detector, worker } = await started()
    detector.push(Int16Array.of(1, 2, 3), 16_000)
    detector.reset()
    detector.close()
    expect(worker.posted.slice(1)).toEqual([
      { type: 'audio', samples: Int16Array.of(1, 2, 3), sampleRate: 16_000 },
      { type: 'reset' },
    ])
    expect(worker.terminated).toBe(true)
  })

  it('rejects with wake_failed when the worker cannot start the engine', async () => {
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    const pending = startKeywordWakeDetector({ basePath: '/talk', wake: WAKE })
    createdWorkers.at(-1)!.answer({ type: 'failed', message: 'integrity check failed' })
    await expect(pending).rejects.toBeInstanceOf(TalkCaptureError)
    await expect(pending).rejects.toMatchObject({ code: 'wake_failed' })
    await expect(pending).rejects.toThrow('integrity check failed')
    expect(createdWorkers.at(-1)!.terminated).toBe(true)
  })

  it('tells onError when the engine fails after it started', async () => {
    globalThis.Worker = FakeWorker as unknown as typeof Worker
    const errors: TalkCaptureError[] = []
    const pending = startKeywordWakeDetector({
      basePath: '/talk',
      wake: WAKE,
      onError: (error) => errors.push(error),
    })
    createdWorkers.at(-1)!.answer({ type: 'ready' })
    await pending
    createdWorkers.at(-1)!.answer({ type: 'failed', message: 'memory access out of bounds' })
    expect(errors.map((error) => error.code)).toEqual(['wake_failed'])
  })
})
