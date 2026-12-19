import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { liveModelCredentials, liveModelEnv } from './support/live-model.js'

/**
 * OC-1 on the real WhatsApp Cloud API, with a person on the other side. The LoopClaw entry runs as a
 * process of its own on the Cloud API number, and the person's WhatsApp number is made the owner.
 * Meta's webhook reaches it through a public tunnel that points at `LOOPCLAW_LIVE_WHATSAPP_PORT`,
 * where this test listens and forwards each request unchanged (the signature still matches) to the
 * instance, keeping a copy. Each case prints what the person must send; the reply is proved by the
 * message id Meta returned for it (`support/whatsapp-api-recorder.ts`) and by the `delivered`
 * status Meta then posts for that id, which only the person's phone receiving it produces.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_WHATSAPP_PERSON=1, the four LOOPCLAW_WHATSAPP_* settings,
 * OPENROUTER_API_KEY, LOOPCLAW_LIVE_WHATSAPP_OWNER (the person's number, digits only, as WhatsApp
 * sends it) and a tunnel from the app's webhook URL to LOOPCLAW_LIVE_WHATSAPP_PORT (default 8787).
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_WHATSAPP_PERSON === '1'
const SETTINGS = [
  'LOOPCLAW_WHATSAPP_ACCESS_TOKEN',
  'LOOPCLAW_WHATSAPP_PHONE_NUMBER_ID',
  'LOOPCLAW_WHATSAPP_APP_SECRET',
  'LOOPCLAW_WHATSAPP_VERIFY_TOKEN',
] as const
const configured = SETTINGS.every((name) => (process.env[name] ?? '').trim() !== '')
const OWNER = (process.env.LOOPCLAW_LIVE_WHATSAPP_OWNER ?? '').trim()
const PORT = Number(process.env.LOOPCLAW_LIVE_WHATSAPP_PORT ?? 8787)
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/openai/gpt-5-mini').trim()
/** The credential of MODEL: OPENROUTER_API_KEY, or LOOPZERO_AUTH_HOME on an `openai-chatgpt/` model. */
const MODEL_ENV = { ...process.env, LOOPCLAW_MODEL: MODEL }
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_WHATSAPP_LOG
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 120_000

interface Inbound {
  readonly from: string
  readonly text: string
}
interface Sent {
  readonly to?: string
  readonly text?: string
  readonly status: number
  readonly id?: string
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

describe.skipIf(!LIVE || !configured || OWNER === '' || liveModelCredentials(MODEL_ENV) === undefined)(
  'LoopClaw on the real WhatsApp Cloud API, with a person in the chat',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-whatsapp-person-'))
    const record = join(root, 'graph-api.jsonl')
    const inbound: Inbound[] = []
    const delivered = new Set<string>()
    let child: ChildProcess | undefined
    let proxy: Server | undefined
    let output = ''

    const sent = (): Sent[] =>
      existsSync(record)
        ? readFileSync(record, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as Sent)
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

    /** Keeps what Meta's webhook carried: each text from a person, and each id it reports delivered. */
    function keep(body: Buffer): void {
      try {
        const payload = JSON.parse(body.toString('utf8')) as {
          entry?: Array<{
            changes?: Array<{
              value?: {
                messages?: Array<{ from: string; text?: { body?: string } }>
                statuses?: Array<{ id: string; status: string }>
              }
            }>
          }>
        }
        for (const change of payload.entry?.flatMap((entry) => entry.changes ?? []) ?? []) {
          for (const message of change.value?.messages ?? [])
            inbound.push({ from: message.from, text: message.text?.body ?? '' })
          for (const status of change.value?.statuses ?? [])
            if (status.status === 'delivered' || status.status === 'read') delivered.add(status.id)
        }
      } catch {
        // A verification GET carries no body.
      }
    }

    async function personSends(text: string): Promise<void> {
      process.stderr.write(`\n>>> send this WhatsApp message to the test number: ${text}\n`)
      await until(
        () => inbound.find((message) => message.from === OWNER && message.text.includes(text)),
        PERSON_TIMEOUT_MS,
        `the person's message "${text}"`,
      )
    }

    /**
     * The reply to the owner that carries `word`, among the sends after the first `after` ones, once
     * Meta reports it delivered to the phone.
     */
    async function deliveredReply(word: string, after = 0): Promise<Sent> {
      const reply = await until(
        () =>
          sent()
            .slice(after)
            .find(
              (call) =>
                call.to === OWNER && call.status === 200 && call.text?.includes(word) === true,
            ),
        REPLY_TIMEOUT_MS,
        `a reply carrying ${word}`,
      )
      await until(
        () => (delivered.has(reply.id ?? '') ? true : undefined),
        REPLY_TIMEOUT_MS,
        `Meta to report ${reply.id ?? ''} delivered`,
      )
      return reply
    }

    beforeAll(async () => {
      const instancePort = 20000 + Math.floor(Math.random() * 20000)
      proxy = createServer((request, response) => {
        void (async () => {
          const body = await readBody(request)
          if (request.method === 'POST') keep(body)
          const headers = new Headers()
          for (const [name, value] of Object.entries(request.headers)) {
            if (
              typeof value === 'string' &&
              !['host', 'connection', 'content-length'].includes(name)
            )
              headers.set(name, value)
          }
          const answer = await fetch(`http://127.0.0.1:${instancePort}${request.url ?? '/'}`, {
            method: request.method,
            headers,
            ...(request.method === 'POST' ? { body: new Uint8Array(body) } : {}),
          }).catch(() => new Response('instance unreachable', { status: 502 }))
          response.writeHead(answer.status, {
            'content-type': answer.headers.get('content-type') ?? 'text/plain',
          })
          response.end(Buffer.from(await answer.arrayBuffer()))
        })()
      })
      await new Promise<void>((resolve) => proxy!.listen(PORT, '127.0.0.1', resolve))
      child = spawn(
        process.execPath,
        [
          '--import',
          join(APP, 'node_modules/tsx/dist/loader.mjs'),
          '--import',
          join(APP, 'tests/live/support/whatsapp-api-recorder.ts'),
          join(APP, 'src/main.ts'),
        ],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            HOME: join(root, 'home'),
            XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
            LOOPCLAW_MODEL: MODEL,
            ...liveModelEnv(MODEL_ENV),
            LOOPCLAW_PORT: String(instancePort),
            LOOPCLAW_OWNERS: `whatsapp:${OWNER}`,
            LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
            LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
            ...Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]!])),
            LOOPCLAW_LIVE_WHATSAPP_RECORD: record,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      const capture = (chunk: Buffer): void => {
        output += chunk.toString()
        if (LOG !== undefined) appendFileSync(LOG, chunk)
      }
      child.stdout?.on('data', capture)
      child.stderr?.on('data', capture)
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
      await new Promise((resolve) => proxy?.close(() => resolve(undefined)) ?? resolve(undefined))
      rmSync(root, { recursive: true, force: true })
    })

    it(
      'answers the owner who messages the number, and Meta reports the answer delivered',
      { timeout: PERSON_TIMEOUT_MS + 2 * REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        await personSends(`Repeat this code back to me: ${word}`)

        const reply = await deliveredReply(word)

        expect(reply.text).toContain(word)
        expect(reply.to).toBe(OWNER)
      },
    )

    it(
      'keeps the conversation across turns',
      { timeout: 2 * PERSON_TIMEOUT_MS + 3 * REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        const before = sent().length
        await personSends(`Remember this code for my next message: ${word}. Reply only with OK.`)
        // Any answer will do here; a model may echo the code instead of saying OK.
        await until(
          () =>
            sent()
              .slice(before)
              .find((call) => call.to === OWNER && call.status === 200),
          REPLY_TIMEOUT_MS,
          'the first reply',
        )

        const answered = sent().length
        await personSends('What was the code I asked you to remember? Reply with the code only.')
        const reply = await deliveredReply(word, answered)

        expect(reply.text).toContain(word)
      },
    )
  },
)
