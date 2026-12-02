import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

import { afterEach, describe, expect, it } from 'vitest'

import {
  decodeWav,
  defaultWakeEngineDir,
  defaultWakeModelDir,
  loadWakeAssets,
  encodeWakePhrase,
  readSentencePieceModel,
  type TalkWakeDescription,
  WAKE_ENGINE,
  WAKE_MODEL,
} from '../../src/talk/index.js'
import { WAKE_WORKER_JS } from '../../src/talk/wake-worker.js'

/**
 * The built engine and the fetched model, run the way the browser runs them: the worker script
 * the routes serve, with the engine's two scripts, in a context of their own. Runs when both are in
 * place (`loopzero-talk-wake build-engine` and `fetch-model`, or the directories named by
 * LOOPZERO_TALK_WAKE_ENGINE_DIR and LOOPZERO_TALK_WAKE_MODEL_DIR).
 */
const ENGINE_DIR = process.env.LOOPZERO_TALK_WAKE_ENGINE_DIR ?? defaultWakeEngineDir()
const MODEL_DIR = process.env.LOOPZERO_TALK_WAKE_MODEL_DIR ?? defaultWakeModelDir()

/** Absent engine or model skips the suite; one present with other bytes fails it. */
function installed(): boolean {
  try {
    loadWakeAssets({ engineDir: ENGINE_DIR, modelDir: MODEL_DIR, wakeWords: ['light up'] })
    return true
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'wake_engine_missing' || code === 'wake_model_missing') return false
    throw error
  }
}
const AVAILABLE = installed()

/**
 * Measured on 2026-12-02: the hearing test (worker start with its WebAssembly compile, then 23 s of
 * audio) took 2.7 s and 2.9 s with no other suite running, and 5.0 to 6.1 s while other builds and
 * suites ran, which broke the 5 s default. The limits leave about ten times the loaded figure for
 * the start alone and twenty times the quiet figure for the whole test.
 */
const WORKER_START_TIMEOUT_MS = 30_000
const HEARING_TEST_TIMEOUT_MS = 60_000

interface StartedWorker {
  readonly out: Array<Record<string, unknown>>
  readonly send: (data: unknown) => void
  /** Cuts the engine off: no message reaches it or comes out of it, so its memory can be collected. */
  readonly stop: () => void
}
const running = new Set<StartedWorker>()
// Runs after a timeout too, so a worker that never answered does not outlive its test.
afterEach(() => {
  for (const worker of running) worker.stop()
  running.clear()
})

/** Starts the served worker in a fresh context whose `fetch` reads the assets from memory. */
async function startWorker(
  wakeWords: readonly string[],
  tamper: (wake: TalkWakeDescription) => TalkWakeDescription = (wake) => wake,
): Promise<StartedWorker> {
  const assets = loadWakeAssets({ engineDir: ENGINE_DIR, modelDir: MODEL_DIR, wakeWords })
  const out: Array<Record<string, unknown>> = []
  let stopped = false
  let answered: (() => void) | undefined
  const scripts = new Map([
    [
      `/talk/wake/${WAKE_ENGINE.script}`,
      readFileSync(join(ENGINE_DIR, WAKE_ENGINE.script), 'utf8'),
    ],
    [`/talk/wake/${WAKE_ENGINE.api}`, readFileSync(join(ENGINE_DIR, WAKE_ENGINE.api), 'utf8')],
  ])
  const context: Record<string, unknown> = {
    console,
    WebAssembly,
    TextDecoder,
    TextEncoder,
    URL,
    setTimeout,
    clearTimeout,
    performance,
    Response,
    // A dedicated worker's globals, so the engine takes its worker path, as in the browser.
    WorkerGlobalScope: function WorkerGlobalScope() {},
    location: { href: 'http://127.0.0.1/talk/wake/worker.js' },
    postMessage: (message: Record<string, unknown>) => {
      if (stopped) return
      out.push(message)
      answered?.()
    },
    fetch: async (url: string, init?: { integrity?: string }) => {
      const name = url.replace('/talk/wake/', '')
      const file = assets.files.get(name)
      // As a browser does: bytes whose hash is not the integrity asked for are refused.
      if (file === undefined) throw new TypeError(`Failed to fetch: ${url} is not served`)
      const actual = `sha256-${createHash('sha256').update(file.bytes).digest('base64')}`
      if (init?.integrity !== actual) {
        throw new TypeError(`Failed to fetch: integrity mismatch for ${url}`)
      }
      return new Response(file.bytes as Uint8Array<ArrayBuffer>)
    },
  }
  context.self = context
  // The engine's own scripts and the worker's source, run as the browser runs them in the worker.
  context.importScripts = (...urls: string[]) => {
    // eslint-disable-next-line sonarjs/code-eval
    for (const url of urls) runInNewContext(scripts.get(url)!, context, { filename: url })
  }
  // eslint-disable-next-line sonarjs/code-eval
  runInNewContext(WAKE_WORKER_JS, context, { filename: 'worker.js' })
  const send = (data: unknown): void => {
    if (!stopped) (context.onmessage as (event: { data: unknown }) => void)({ data })
  }
  let deadline: ReturnType<typeof setTimeout> | undefined
  const worker: StartedWorker = {
    out,
    send,
    stop: () => {
      stopped = true
      clearTimeout(deadline)
      // Its globals stay, so a start still in flight settles quietly into a postMessage that drops.
      context.onmessage = null
    },
  }
  running.add(worker)
  const firstAnswer = new Promise<void>((resolve, reject) => {
    answered = resolve
    deadline = setTimeout(() => {
      reject(new Error(`the wake worker did not answer start within ${WORKER_START_TIMEOUT_MS} ms`))
    }, WORKER_START_TIMEOUT_MS)
  })
  send({ type: 'start', base: '/talk', wake: tamper(assets.description) })
  await firstAnswer
  clearTimeout(deadline)
  return worker
}

function sample(name: string): Int16Array {
  return decodeWav(new Uint8Array(readFileSync(join(MODEL_DIR, name)))).samples
}

describe.skipIf(!AVAILABLE)('the built wake engine with the fetched model', () => {
  it('spells the phrases of the model card as its own keyword list does', () => {
    const model = readSentencePieceModel(readFileSync(join(MODEL_DIR, WAKE_MODEL.tokenizer)))
    // test_wavs/test_keywords.txt and keywords.txt of the model, 2024-01-01.
    expect(encodeWakePhrase(model, 'light up').join(' ')).toBe('▁ L IGHT ▁UP')
    expect(encodeWakePhrase(model, 'lovely child').join(' ')).toBe('▁LOVE LY ▁CHI L D')
    expect(encodeWakePhrase(model, 'forever').join(' ')).toBe('▁FOR E VER')
    expect(encodeWakePhrase(model, 'merry christmas').join(' ')).toBe('▁ME R RY ▁ CH R IST MA S')
    expect(encodeWakePhrase(model, 'hey loopzero').join(' ')).toBe('▁HE Y ▁LO O P Z ER O')
  })

  it(
    'hears each keyword in the recordings that say it and nothing in those that do not',
    { timeout: HEARING_TEST_TIMEOUT_MS },
    async () => {
      const { out, send } = await startWorker([
        'light up',
        'lovely child',
        'forever',
        'hey loopzero',
      ])
      expect(out[0]).toEqual({ type: 'ready' })
      const detections = (name: string): unknown[] => {
        out.length = 0
        const samples = sample(name)
        for (let i = 0; i < samples.length; i += 4000) {
          send({ type: 'audio', samples: samples.subarray(i, i + 4000), sampleRate: 16_000 })
        }
        send({ type: 'reset' })
        return out.map((message) => message.label)
      }
      expect(detections('test_wavs/0.wav')).toEqual(['wake0'])
      expect(detections('test_wavs/1.wav')).toEqual(['wake1', 'wake2'])
    },
  )

  it(
    'reports failed, not ready, when a file is not the one its integrity names',
    { timeout: HEARING_TEST_TIMEOUT_MS },
    async () => {
      const { out } = await startWorker(['forever'], (wake) => ({
        ...wake,
        model: { ...wake.model, encoder: { ...wake.model.encoder, integrity: 'sha256-AAAA' } },
      }))
      expect(out[0]).toMatchObject({ type: 'failed' })
    },
  )
})
