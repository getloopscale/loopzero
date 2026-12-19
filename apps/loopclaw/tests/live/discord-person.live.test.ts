import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { liveModelCredentials, liveModelEnv } from './support/live-model.js'

/**
 * OC-4 on the real Discord, with a person on the other side. The LoopClaw entry runs as a process of
 * its own on the bot token, the person is made the owner, and each case prints what the person must
 * send to the bot in a direct message. What happened is read back from Discord's REST API with the
 * bot token, not from LoopClaw: the person's message, then the bot's answer after it in that channel.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_DISCORD_PERSON=1, LOOPCLAW_DISCORD_TOKEN, OPENROUTER_API_KEY
 * and LOOPCLAW_LIVE_DISCORD_OWNER, the Discord user id of the person, who must share a server with
 * the bot. Nothing else may hold the bot's gateway session while it runs.
 * `LOOPCLAW_LIVE_DISCORD_LOG` names a file that gets the instance's whole output, for a failure.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_DISCORD_PERSON === '1'
const TOKEN = (process.env.LOOPCLAW_DISCORD_TOKEN ?? '').trim()
const OWNER = (process.env.LOOPCLAW_LIVE_DISCORD_OWNER ?? '').trim()
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/openai/gpt-5-mini').trim()
/** The credential of MODEL: OPENROUTER_API_KEY, or LOOPZERO_AUTH_HOME on an `openai-chatgpt/` model. */
const MODEL_ENV = { ...process.env, LOOPCLAW_MODEL: MODEL }
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_DISCORD_LOG
const API = 'https://discord.com/api/v10'
/** How long a case waits for the person to send the message it asked for. */
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 120_000

interface DiscordMessage {
  readonly id: string
  readonly content: string
  readonly author: { readonly id: string; readonly bot?: boolean }
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

async function discord<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bot ${TOKEN}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok)
    throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`)
  return (await response.json()) as T
}

describe.skipIf(!LIVE || TOKEN === '' || OWNER === '' || liveModelCredentials(MODEL_ENV) === undefined)(
  'LoopClaw on the real Discord, with a person in a direct message',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-discord-person-'))
    let child: ChildProcess | undefined
    let output = ''
    let botId = ''
    let dmChannel = ''

    async function until<T>(
      find: () => Promise<T | undefined>,
      timeoutMs: number,
      what: string,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = await find()
        if (found !== undefined) return found
        if (Date.now() > deadline)
          throw new Error(`timed out waiting for ${what}\n${output.slice(-2000)}`)
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }

    /** The direct-message channel's messages newer than `after`, oldest first. */
    async function messagesAfter(after: string): Promise<DiscordMessage[]> {
      const page = await discord<DiscordMessage[]>(
        'GET',
        `/channels/${dmChannel}/messages?after=${after}&limit=50`,
      )
      return [...page].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    }

    /** Asks the person to send `text` and waits for it to land in the direct message, from the owner. */
    async function personSends(text: string, after: string): Promise<DiscordMessage> {
      process.stderr.write(`\n>>> send the bot this direct message on Discord: ${text}\n`)
      return until(
        async () =>
          (await messagesAfter(after)).find(
            (message) => message.author.id === OWNER && message.content.includes(text),
          ),
        PERSON_TIMEOUT_MS,
        `the person's message "${text}"`,
      )
    }

    /** The id of the newest message in the direct message, so a case reads only what came after it. */
    async function newest(): Promise<string> {
      const [last] = await discord<DiscordMessage[]>(
        'GET',
        `/channels/${dmChannel}/messages?limit=1`,
      )
      return last?.id ?? '0'
    }

    beforeAll(async () => {
      botId = (await discord<{ id: string }>('GET', '/users/@me')).id
      dmChannel = (
        await discord<{ id: string }>('POST', '/users/@me/channels', { recipient_id: OWNER })
      ).id
      const port = 20000 + Math.floor(Math.random() * 20000)
      child = spawn(
        process.execPath,
        ['--import', join(APP, 'node_modules/tsx/dist/loader.mjs'), join(APP, 'src/main.ts')],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            HOME: join(root, 'home'),
            XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
            LOOPCLAW_MODEL: MODEL,
            ...liveModelEnv(MODEL_ENV),
            LOOPCLAW_PORT: String(port),
            LOOPCLAW_OWNERS: `discord:${OWNER}`,
            LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
            LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
            LOOPCLAW_DISCORD_TOKEN: TOKEN,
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
        async () => (output.includes('control plane listening') ? true : undefined),
        60_000,
        'the instance to start',
      )
      // The gateway session opens after the control plane; give it time to identify before asking.
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }, 120_000)

    afterAll(async () => {
      child?.kill('SIGTERM')
      await new Promise((resolve) => setTimeout(resolve, 2000))
      child?.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    })

    it(
      'answers the owner who messages the bot directly',
      { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        const sent = await personSends(`Repeat this code back to me: ${word}`, await newest())

        const reply = await until(
          async () =>
            (await messagesAfter(sent.id)).find(
              (message) => message.author.id === botId && message.content.includes(word),
            ),
          REPLY_TIMEOUT_MS,
          'the reply',
        )
        expect(reply.author.id).toBe(botId)
        expect(reply.content).toContain(word)
      },
    )

    it(
      'keeps the conversation across turns in that direct message',
      { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        const first = await personSends(
          `Remember this code for my next message: ${word}. Reply only with OK.`,
          await newest(),
        )
        await until(
          async () =>
            (await messagesAfter(first.id)).find((message) => message.author.id === botId),
          REPLY_TIMEOUT_MS,
          'the first reply',
        )

        const second = await personSends(
          'What was the code I asked you to remember? Reply with the code only.',
          first.id,
        )
        const reply = await until(
          async () =>
            (await messagesAfter(second.id)).find(
              (message) => message.author.id === botId && message.content.includes(word),
            ),
          REPLY_TIMEOUT_MS,
          'the reply with the remembered code',
        )
        expect(reply.content).toContain(word)
      },
    )
  },
)
