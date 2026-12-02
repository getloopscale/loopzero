import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { decodeWav, type PcmAudio, type TalkWireEvent } from 'loopzero-host/talk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { WEBCHAT_TALK_PATH } from '../../src/voice/talk.js'
import { stopProcessGroup } from '../stop-process-group.js'

/**
 * Talk mode (OC-100) and its wake word (OC-101) against real models, through the BUILT entry
 * (`dist/main.js`) and the WebChat talk routes a browser streams its microphone to.
 *
 * The speech is real recorded audio: `fixtures/talk-speech-2026-12-01/` holds two clips a real
 * text-to-speech model said on that date (`provenance.json` names the model, voice and texts). Each
 * run transcribes them with a real model, runs a real turn and synthesizes a real spoken answer,
 * which is then transcribed again to show it says what the turn answered.
 *
 * Runs only with LOOPCLAW_LIVE=1 and OPENROUTER_API_KEY. The model is LOOPCLAW_MODEL or
 * `openrouter/google/gemini-2.5-flash-lite`, with `openrouter/anthropic/claude-sonnet-4.5` as the
 * fallback a provider 5xx moves to. Build first: `pnpm --filter loopclaw run build` and, for the
 * browser case, `pnpm --filter loopclaw run build:web` (it also needs Chromium under
 * ~/.cache/ms-playwright, which the browser:install script puts there).
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const APP_DIR = fileURLToPath(new URL('../..', import.meta.url))
const FIXTURES = fileURLToPath(new URL('./fixtures/talk-speech-2026-12-01/', import.meta.url))
const TOKEN = `live-talk-token-${randomBytes(16).toString('hex')}`
const MODEL = process.env.LOOPCLAW_MODEL ?? 'openrouter/google/gemini-2.5-flash-lite'
const FALLBACK_MODEL = 'openrouter/anthropic/claude-sonnet-4.5'
const CHUNK_MS = 250

interface Instance {
  readonly base: string
  readonly output: () => string
  stop(): Promise<void>
}

async function startTalkInstance(extraEnv: Record<string, string>): Promise<Instance> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error('LOOPCLAW_LIVE=1 needs OPENROUTER_API_KEY for the talk run')
  const entry = join(APP_DIR, 'dist', 'main.js')
  if (!existsSync(entry))
    throw new Error(`${entry} is missing: run pnpm --filter loopclaw run build`)
  const home = mkdtempSync(join(tmpdir(), 'loopclaw-live-talk-'))
  const child: ChildProcess = spawn(process.execPath, [entry], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LOOPCLAW_MODEL: MODEL,
      LOOPCLAW_MODEL_FALLBACK: FALLBACK_MODEL,
      OPENROUTER_API_KEY: key,
      LOOPCLAW_PORT: '0',
      LOOPCLAW_WEBCHAT_TOKEN: TOKEN,
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_WORKSPACE: home,
      LOOPCLAW_TALK: 'on',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGINT')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
      await gone
      clearTimeout(timer)
    }
    rmSync(home, { recursive: true, force: true })
  }
  // A cold start on a loaded host has taken over 20 s; the listening line is what is awaited.
  const deadline = Date.now() + 60_000
  for (;;) {
    const bound = /loopclaw: control plane listening on 127\.0\.0\.1:(\d+)/.exec(output)
    if (bound !== null) return { base: `http://127.0.0.1:${bound[1]}`, output: () => output, stop }
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop()
      throw new Error(
        `the entry did not start listening (exit ${String(child.exitCode)}): ${output}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const auth = { authorization: `Bearer ${TOKEN}` }

function fixture(name: string): PcmAudio {
  return decodeWav(new Uint8Array(readFileSync(join(FIXTURES, name))))
}

/** Reads a conversation's talk events into a list as they arrive. */
function listen(base: string, chatId: string) {
  const events: TalkWireEvent[] = []
  const gone = new AbortController()
  const done = (async () => {
    const response = await fetch(`${base}${WEBCHAT_TALK_PATH}/events?chat=${chatId}`, {
      headers: auth,
      signal: gone.signal,
    })
    if (!response.ok) throw new Error(`the event stream answered ${response.status}`)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffered = ''
    for (;;) {
      const { done: ended, value } = await reader.read()
      if (ended) return
      buffered += value
      const blocks = buffered.split('\n\n')
      buffered = blocks.pop() ?? ''
      for (const block of blocks) {
        if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)) as TalkWireEvent)
      }
    }
  })().catch((error: unknown) => {
    if (!gone.signal.aborted) throw error
  })
  return {
    events,
    async waitFor<E extends TalkWireEvent>(
      predicate: (event: TalkWireEvent) => event is E,
      what: string,
      timeoutMs = 90_000,
    ): Promise<E> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = events.find(predicate)
        if (found !== undefined) return found
        if (Date.now() > deadline)
          throw new Error(`no ${what} within ${timeoutMs} ms: ${JSON.stringify(events)}`)
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    },
    async close() {
      gone.abort()
      await done
    },
  }
}

/** Posts a clip the way the page does: 250 ms of 16-bit PCM per request, in order. */
async function speak(base: string, chatId: string, audio: PcmAudio): Promise<void> {
  const step = Math.round((audio.sampleRate * CHUNK_MS) / 1000)
  for (let offset = 0; offset < audio.samples.length; offset += step) {
    const slice = audio.samples.slice(offset, offset + step)
    const response = await fetch(
      `${base}${WEBCHAT_TALK_PATH}/audio?chat=${chatId}&rate=${audio.sampleRate}`,
      {
        method: 'POST',
        headers: auth,
        body: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength),
      },
    )
    expect(response.status).toBe(204)
  }
}

/** Transcribes the spoken answer with a real model, to show the speech says what the turn answered. */
async function transcribeSpeech(
  event: Extract<TalkWireEvent, { type: 'speech' }>,
): Promise<string> {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'google/gemini-2.5-flash-lite',
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Transcribe this audio verbatim. Reply with the transcript only.',
            },
            { type: 'input_audio', input_audio: { data: event.audio, format: 'mp3' } },
          ],
        },
      ],
    }),
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { choices: { message: { content: string } }[] }
  return body.choices[0]!.message.content
}

const isType =
  <T extends TalkWireEvent['type']>(type: T) =>
  (event: TalkWireEvent): event is Extract<TalkWireEvent, { type: T }> =>
    event.type === type

describe.skipIf(!LIVE)('talk mode against real models', () => {
  describe('without a wake word', () => {
    let instance: Instance | undefined
    beforeAll(async () => {
      instance = await startTalkInstance({})
    }, 90_000)
    afterAll(async () => instance?.stop(), 15_000)

    it(
      'answers recorded speech posted to the talk routes with a real transcript, a real turn and real speech',
      { timeout: 180_000 },
      async () => {
        const chatId = 'talk-live-continuous'
        const stream = listen(instance!.base, chatId)
        try {
          await speak(instance!.base, chatId, fixture('no-wake-question.wav'))
          const speech = await stream.waitFor(isType('speech'), 'spoken answer')
          const transcript = stream.events.find(isType('transcript'))
          const reply = stream.events.find(isType('reply'))
          expect(stream.events[0], instance!.output()).toEqual({ type: 'speech_start' })
          expect(transcript?.text.toLowerCase()).toContain('capital of germany')
          expect(transcript?.accepted).toBe(true)
          expect(reply?.text.toLowerCase(), instance!.output()).toContain('berlin')
          expect(speech.mediaType).toBe('audio/mpeg')
          expect(Buffer.from(speech.audio, 'base64').byteLength).toBeGreaterThan(2_000)
          expect((await transcribeSpeech(speech)).toLowerCase()).toContain('berlin')
          expect(instance!.output()).not.toContain(TOKEN)
        } finally {
          await stream.close()
        }
      },
    )
  })

  describe('with the wake word "hey loopzero"', () => {
    let instance: Instance | undefined
    beforeAll(async () => {
      instance = await startTalkInstance({ LOOPCLAW_TALK_WAKE_WORDS: 'hey loopzero' })
    }, 90_000)
    afterAll(async () => instance?.stop(), 15_000)

    it(
      'ignores recorded speech without the wake phrase and answers speech that starts with it',
      { timeout: 240_000 },
      async () => {
        const chatId = 'talk-live-wake'
        const stream = listen(instance!.base, chatId)
        try {
          await speak(instance!.base, chatId, fixture('no-wake-question.wav'))
          const ignored = await stream.waitFor(
            isType('transcript'),
            'transcript of the unaddressed speech',
          )
          expect(ignored).toMatchObject({ accepted: false })
          expect(ignored.type === 'transcript' && ignored.text.toLowerCase()).toContain('germany')
          // The ignored utterance starts no turn: nothing but its transcript follows it.
          await new Promise((resolve) => setTimeout(resolve, 5_000))
          expect(
            stream.events.filter((event) => event.type === 'reply' || event.type === 'speech'),
          ).toEqual([])

          await speak(instance!.base, chatId, fixture('wake-question.wav'))
          const speech = await stream.waitFor(isType('speech'), 'spoken answer to the wake phrase')
          const accepted = stream.events
            .filter(isType('transcript'))
            .find((event) => event.accepted)
          expect(accepted?.wakeWord).toBe('hey loopzero')
          const reply = stream.events.find(isType('reply'))
          expect(reply?.text.toLowerCase(), instance!.output()).toContain('paris')
          expect((await transcribeSpeech(speech)).toLowerCase()).toContain('paris')
        } finally {
          await stream.close()
        }
      },
    )

    it(
      'speech that starts while an answer is being prepared abandons that answer (barge-in)',
      { timeout: 240_000 },
      async () => {
        const chatId = 'talk-live-barge-in'
        const stream = listen(instance!.base, chatId)
        try {
          await speak(instance!.base, chatId, fixture('wake-question.wav'))
          await stream.waitFor(
            (event): event is Extract<TalkWireEvent, { type: 'transcript' }> =>
              event.type === 'transcript' && event.accepted,
            'the accepted transcript of the first question',
          )
          // The turn for the first question is running now; the session is awake, so this speech counts.
          await speak(instance!.base, chatId, fixture('no-wake-question.wav'))
          await stream.waitFor(isType('interrupted'), 'the first answer to be abandoned')
          const speech = await stream.waitFor(
            isType('speech'),
            'the spoken answer to the second question',
          )
          const replies = stream.events.filter(isType('reply'))
          expect(replies, JSON.stringify(stream.events)).toHaveLength(1)
          expect(replies[0]!.text.toLowerCase()).toContain('berlin')
          expect(stream.events.filter(isType('speech'))).toEqual([speech])
        } finally {
          await stream.close()
        }
      },
    )

    it(
      'headless Chromium with a fake microphone playing the wake phrase gets the answer on the WebChat page',
      { timeout: 240_000 },
      async () => {
        const page = await fetch(`${instance!.base}/webchat`)
        expect(page.status, 'GET /webchat: run build:web if this is 503').toBe(200)
        const browser = await launchChromium(join(FIXTURES, 'wake-question.wav'))
        try {
          const tab = await browser.open(`${instance!.base}/webchat`)
          await tab.waitFor(
            `location.href.startsWith(${JSON.stringify(instance!.base)}) && document.readyState === 'complete'`,
            'the WebChat page to load',
            20_000,
          )
          await tab.evaluate(
            `sessionStorage.setItem('loopclaw.webchat.token', ${JSON.stringify(TOKEN)})`,
          )
          await tab.evaluate('location.reload()')
          await tab.waitFor(
            `document.querySelector('.claw-talk-button') !== null`,
            'the talk button',
            20_000,
          )
          await tab.evaluate(`document.querySelector('.claw-talk-button').click()`)
          await tab.waitFor(
            `document.querySelector('.claw-talk-button')?.getAttribute('aria-pressed') === 'true'`,
            'talk mode to start',
            20_000,
          )
          const answer = await tab.waitFor(
            `document.querySelector('.claw-talk-answer')?.textContent ?? ''`,
            'the spoken answer on the page',
            150_000,
          )
          expect(String(answer).toLowerCase(), instance!.output()).toContain('paris')
          const heard = await tab.evaluate(
            `document.querySelector('.claw-talk-heard')?.textContent ?? ''`,
          )
          expect(String(heard).toLowerCase()).toContain('capital of france')
          expect(await tab.evaluate(`document.querySelector('.claw-talk-failed') === null`)).toBe(
            true,
          )
        } finally {
          await browser.close()
        }
      },
    )
  })
})

function chromiumBinary(): string {
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')
  const builds = readdirSync(base)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
  if (builds.length === 0)
    throw new Error(`no chromium build in ${base}; run the browser:install script`)
  return join(base, builds[0]!, 'chrome-linux64', 'chrome')
}

interface Tab {
  evaluate(expression: string): Promise<unknown>
  /** Polls `expression` until it is truthy and returns that value. */
  waitFor(expression: string, what: string, timeoutMs: number): Promise<unknown>
}

/**
 * Headless Chromium whose microphone is a WAV file (`--use-file-for-fake-audio-capture`, played
 * once), driven over the DevTools protocol with Node's own WebSocket: no browser library is a
 * dependency of this package.
 */
async function launchChromium(
  audioFile: string,
): Promise<{ open(url: string): Promise<Tab>; close(): Promise<void> }> {
  const profile = mkdtempSync(join(tmpdir(), 'loopclaw-talk-chromium-'))
  const child = spawn(
    chromiumBinary(),
    [
      '--headless=new',
      '--no-sandbox',
      '--no-first-run',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${audioFile}%noloop`,
      '--autoplay-policy=no-user-gesture-required',
      'about:blank',
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: true,
    },
  )
  let stderr = ''
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Chromium did not open DevTools: ${stderr}`)),
      20_000,
    )
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr)
      if (match !== null) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    })
    child.once('exit', (code) => reject(new Error(`Chromium exited with ${code}: ${stderr}`)))
  })
  const http = endpoint.replace(/^ws:\/\/([^/]+)\/.*$/, 'http://$1')
  const sockets: WebSocket[] = []
  return {
    async open(url) {
      const target = (await (
        await fetch(`${http}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
      ).json()) as {
        webSocketDebuggerUrl: string
      }
      const socket = new WebSocket(target.webSocketDebuggerUrl)
      sockets.push(socket)
      await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('error', reject, { once: true })
      })
      let nextId = 0
      const pending = new Map<
        number,
        (message: { result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }) => void
      >()
      socket.addEventListener('message', (message) => {
        const parsed = JSON.parse(String(message.data)) as {
          id?: number
          result?: { result?: { value?: unknown }; exceptionDetails?: unknown }
        }
        if (parsed.id !== undefined) pending.get(parsed.id)?.(parsed)
      })
      const evaluate = (expression: string): Promise<unknown> =>
        new Promise((resolve, reject) => {
          const id = ++nextId
          pending.set(id, (reply) => {
            pending.delete(id)
            if (reply.result?.exceptionDetails !== undefined)
              reject(new Error(JSON.stringify(reply.result.exceptionDetails)))
            else resolve(reply.result?.result?.value)
          })
          socket.send(
            JSON.stringify({
              id,
              method: 'Runtime.evaluate',
              params: { expression, returnByValue: true, awaitPromise: true },
            }),
          )
        })
      return {
        evaluate,
        async waitFor(expression, what, timeoutMs) {
          const deadline = Date.now() + timeoutMs
          for (;;) {
            try {
              const value = await evaluate(expression)
              if (value) return value
            } catch (error) {
              // A reload replaces the page's context mid-call; the next poll runs in the new one.
              if (Date.now() > deadline) throw error
            }
            if (Date.now() > deadline) {
              const shown = await evaluate(`document.body?.innerText.slice(0, 400) ?? ''`).catch(
                String,
              )
              throw new Error(
                `${what} did not happen within ${timeoutMs} ms; the page shows: ${String(shown)}`,
              )
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
          }
        },
      }
    },
    async close() {
      for (const socket of sockets) socket.close()
      await stopProcessGroup(child)
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
  }
}
