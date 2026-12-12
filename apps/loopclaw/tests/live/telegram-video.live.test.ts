import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * OC-64 on the real Telegram, with a person in the chat: a clip that `video_generate` made reaches
 * the chat as a video Telegram plays in place, not as a document to download. The chat model is
 * real (OpenRouter); the video provider is a loopback copy of OpenRouter's `/videos` job API
 * (`LOOPCLAW_MEDIA_BASE_URL`) that serves an H.264 MP4 made with ffmpeg, so the run pays for no
 * generation. What Telegram made of the upload is read from the message it returned
 * (`support/telegram-api-recorder.ts`): a `video` field, and no `document`.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_TELEGRAM_PERSON=1, LOOPCLAW_TELEGRAM_TOKEN,
 * OPENROUTER_API_KEY and LOOPCLAW_LIVE_TELEGRAM_OWNER, the Telegram user id of the person, who is
 * made the owner. Needs ffmpeg on the PATH. `LOOPCLAW_LIVE_TELEGRAM_LOG` names a file that gets the
 * instance's whole output, for a failure.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_TELEGRAM_PERSON === '1'
const TOKEN = (process.env.LOOPCLAW_TELEGRAM_TOKEN ?? '').trim()
const OWNER = (process.env.LOOPCLAW_LIVE_TELEGRAM_OWNER ?? '').trim()
const OPENROUTER = (process.env.OPENROUTER_API_KEY ?? '').trim()
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/mistralai/mistral-small-3.2-24b-instruct').trim()
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_TELEGRAM_LOG
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 180_000

interface Call {
  readonly at: number
  readonly method: string
  readonly ok?: boolean
  readonly from_id?: number
  readonly chat_id?: number | string
  readonly text?: string
  readonly result_chat_id?: number
  readonly result_video?: boolean
  readonly result_document?: boolean
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

/** Three seconds of ffmpeg's test pattern as an H.264 MP4 that starts playing before it loads. */
function makeClip(dir: string): Buffer {
  const path = join(dir, 'clip.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=320x240:rate=24',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    path,
  ])
  return readFileSync(path)
}

/** OpenRouter's `/videos` job API on loopback: one job, completed on its first status read, serving `clip`. */
async function videoEndpoint(clip: Buffer): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const path = request.url ?? ''
      if (request.method === 'POST' && path.endsWith('/videos')) {
        return void response
          .writeHead(202, { 'content-type': 'application/json' })
          .end(JSON.stringify({ id: 'job-1', status: 'pending' }))
      }
      if (path.endsWith('/videos/job-1')) {
        return void response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ id: 'job-1', status: 'completed' }))
      }
      if (path.includes('/videos/job-1/content'))
        return void response.writeHead(200, { 'content-type': 'video/mp4' }).end(clip)
      response.writeHead(404).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1` }
}

describe.skipIf(!LIVE || TOKEN === '' || OWNER === '' || OPENROUTER === '')(
  'a generated clip on the real Telegram, with a person in the chat',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-telegram-video-'))
    const record = join(root, 'bot-api.jsonl')
    let child: ChildProcess | undefined
    let endpoint: Server | undefined
    let output = ''

    const calls = (): Call[] =>
      existsSync(record)
        ? readFileSync(record, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as Call)
        : []

    async function until<T>(
      find: () => T | undefined,
      timeoutMs: number,
      what: string,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = find()
        if (found !== undefined) return found
        if (Date.now() > deadline)
          throw new Error(`timed out waiting for ${what}\n${output.slice(-2000)}`)
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }

    beforeAll(async () => {
      const stub = await videoEndpoint(makeClip(root))
      endpoint = stub.server
      const port = 20000 + Math.floor(Math.random() * 20000)
      child = spawn(
        process.execPath,
        [
          '--import',
          join(APP, 'node_modules/tsx/dist/loader.mjs'),
          '--import',
          join(APP, 'tests/live/support/telegram-api-recorder.ts'),
          join(APP, 'src/main.ts'),
        ],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            HOME: join(root, 'home'),
            XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
            LOOPCLAW_MODEL: MODEL,
            OPENROUTER_API_KEY: OPENROUTER,
            LOOPCLAW_PORT: String(port),
            LOOPCLAW_OWNERS: `telegram:${OWNER}`,
            LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
            LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
            LOOPCLAW_TELEGRAM_TOKEN: TOKEN,
            LOOPCLAW_VIDEO_MODEL: 'openrouter/stub-video',
            LOOPCLAW_MEDIA_BASE_URL: stub.url,
            LOOPCLAW_LIVE_TELEGRAM_RECORD: record,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      const keep = (chunk: Buffer): void => {
        output += chunk.toString()
        if (LOG !== undefined) appendFileSync(LOG, chunk)
      }
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      await until(
        () => (output.includes('control plane listening') ? true : undefined),
        60_000,
        'the instance to start',
      )
    }, 120_000)

    afterAll(async () => {
      child?.kill('SIGTERM')
      await new Promise((resolve) => setTimeout(resolve, 2000))
      child?.kill('SIGKILL')
      await new Promise(
        (resolve) => endpoint?.close(() => resolve(undefined)) ?? resolve(undefined),
      )
      rmSync(root, { recursive: true, force: true })
    })

    it(
      'sends the clip as a video Telegram plays in the chat, not as a document',
      { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS },
      async () => {
        const text = `Use the video_generate tool to make a short clip of a red circle rolling. ${nonce()}`
        process.stderr.write(`\n>>> send the bot this message: ${text}\n`)
        const inbound = await until(
          () =>
            calls().find(
              (call) =>
                call.method === 'inbound' &&
                String(call.from_id) === OWNER &&
                call.text?.includes(text) === true,
            ),
          PERSON_TIMEOUT_MS,
          `the person's message "${text}"`,
        )

        const video = await until(
          () =>
            calls().find(
              (call) =>
                call.at > inbound.at &&
                call.method === 'sendVideo' &&
                call.ok === true &&
                String(call.result_chat_id) === String(inbound.chat_id),
            ),
          REPLY_TIMEOUT_MS,
          'the clip sent through sendVideo',
        )

        expect(video.result_video).toBe(true)
        expect(video.result_document).toBeUndefined()
        expect(
          calls().filter((call) => call.at > inbound.at && call.method === 'sendDocument'),
        ).toEqual([])
      },
    )
  },
)
